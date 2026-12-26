import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { cpus, freemem, tmpdir, totalmem } from 'node:os'
import { basename, dirname, join } from 'node:path'
import {
  VOICE_MAX_WAV_BYTES,
  VOICE_MODEL_BASE_URL,
  VOICE_MODELS,
  WHISPER_RELEASE_API,
  WHISPER_RELEASES_API,
  WHISPER_WINDOWS_ASSET,
  parseWhisperOutput,
  recommendVoiceModel,
  voiceModelSpec
} from './catalog.mjs'
import { holdBusy } from './busy.mjs'
import { ZipReader } from './zip.mjs'
import { adoptSharedModel, holdSharedModel, sharedModelPath, sharedModelPresent, sharedPartPath } from './shared-models.mjs'
import { TRANSCRIBE_RUNTIME_BYTES, TRANSCRIBE_VERSION, TranscribeWorker, hasSpeech, installRuntime, runtimeDir, runtimeReady, splitPcm, transcribeSupported, wavToPcm } from './transcribe-engine.mjs'
const VOICE_DIR = join(process.env.INKSTONE_DATA_ROOT ?? '', 'voice')
const MODELS_DIR = join(VOICE_DIR, 'models')
const BIN_DIR = join(VOICE_DIR, 'bin')
const STALE_PART_MS = 60 * 60_000
const BINARY_NAMES = ['whisper-cli.exe', 'whisper-cli']
const MAX_BINARY_ZIP_BYTES = 100 * 1024 * 1024
const MAX_BINARY_ENTRY_BYTES = 64 * 1024 * 1024
const PLAN_TTL_MS = 30 * 60_000
const WORKER_IDLE_MS = 10 * 60_000
const WHISPER_ASSET_SHA256 = {
  'b5454/whisper-bin-x64.zip': '6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb',
  'b5454/whisper-bin-win-cpu-arm64.zip': '28c37e7b598c3d9bbfef94f3bd67f2ee6f12b7c86f3da5edcf5e4308d615ff6d'
}
function whisperAssetSha256(tag, assetName) {
  return WHISPER_ASSET_SHA256[`${tag}/${assetName}`]
}
function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}
function whisperAssetProblem(expected, digest) {
  if (!expected) return '没有这个版本转写程序的校验值，已中止下载'
  return digest === expected ? void 0 : '程序包校验失败（SHA-256 不一致），已删除下载内容'
}
function voiceModelProblem(expected, digest) {
  if (!expected) return '没有这个模型的校验值，已中止下载'
  return digest === expected ? void 0 : '模型校验失败（SHA-256 不一致），已删除下载内容'
}
class VoiceService {
  constructor(getSettings) {
    this.getSettings = getSettings
  }
  getSettings
  plans = new Map()
  assets = new Map()
  progress = null
  abort = null
  backend = 'unknown'
  worker = null
  workerStart = null
  idleTimer = null
  transcriber = new TranscribeWorker(VOICE_DIR)
  held = new Set()
  dispose() {
    this.stopWorker()
    this.transcriber.stop()
    this.abort?.abort()
  }
  async holdShared(model) {
    if (model.engine !== 'transcribe' || !model.catalogId || this.held.has(model.path)) return
    const spec = voiceModelSpec(model.catalogId)
    if (!spec) return
    await holdSharedModel(spec.file).catch(() => void 0)
    this.held.add(model.path)
  }
  stopWorker() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    const worker = this.worker
    this.worker = null
    if (!worker) return
    worker.proxy.close()
    if (worker.process.exitCode === null) worker.process.kill()
  }
  scheduleWorkerIdle() {
    if (!this.worker) return
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => this.stopWorker(), WORKER_IDLE_MS)
    this.idleTimer.unref?.()
  }
  async server(binary, model, language) {
    const executable = join(dirname(binary), process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server')
    if (!await isFile(executable)) return null
    const key = `${binary}|${model}|${language}`
    if (this.workerStart) await this.workerStart
    if (this.worker?.key === key) {
      this.scheduleWorkerIdle()
      return this.worker.url
    }
    this.stopWorker()
    this.workerStart = (async () => {
      const port = await new Promise((resolve, reject) => {
        const listener = createServer()
        listener.on('error', reject)
        listener.listen(0, '127.0.0.1', () => {
          const address = listener.address()
          listener.close(() => typeof address === 'object' && address ? resolve(address.port) : reject(new Error('无法分配本地转写端口')))
        })
      })
      const child = spawn(executable, ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-l', language, '-t', String(Math.max(1, Math.min(8, cpus().length - 1)))], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const childUrl = `http://127.0.0.1:${port}`
      const token = randomUUID()
      let log = '', failure = ''
      child.on('error', (error) => {
        failure = error.message
      })
      child.on('exit', (code) => {
        failure = `转写服务退出（${code}）：${log.slice(-1200)}`
        if (this.worker?.process === child) {
          this.worker.proxy.close()
          this.worker = null
        }
      })
      const collect = (chunk) => {
        log = (log + chunk.toString()).slice(-16_000)
        if (/CUDA.*(device|GPU)|using CUDA|ggml_cuda_init: found/i.test(log)) this.backend = 'cuda'
        else if (/use gpu\s*=\s*0|CPU backend/i.test(log)) this.backend = 'cpu'
      }
      child.stdout?.on('data', collect)
      child.stderr?.on('data', collect)
      this.backend = 'unknown'
      try {
        const deadline = Date.now() + 90_000
        while (Date.now() < deadline) {
          if (failure) throw new Error(failure)
          try {
            const response = await fetch(childUrl, { signal: AbortSignal.timeout(1_000) })
            if (response.status < 500) {
              const proxy = createHttpServer((req, res) => {
                if (req.headers.authorization !== `Bearer ${token}`) {
                  res.writeHead(401).end()
                  return
                }
                const upstream = httpRequest(new URL(req.url ?? '/', childUrl), { method: req.method, headers: { ...req.headers, host: `127.0.0.1:${port}` } }, (reply) => {
                  res.writeHead(reply.statusCode ?? 502, reply.headers)
                  reply.pipe(res)
                })
                req.pipe(upstream)
                upstream.on('error', () => {
                  if (!res.headersSent) res.writeHead(502)
                  res.end()
                })
              })
              const proxyPort = await new Promise((resolve, reject) => {
                proxy.once('error', reject)
                proxy.listen(0, '127.0.0.1', () => {
                  const address = proxy.address()
                  typeof address === 'object' && address ? resolve(address.port) : reject(new Error('无法启动本地鉴权代理'))
                })
              })
              const url = `http://127.0.0.1:${proxyPort}`
              this.worker = { process: child, key, url, token, proxy }
              this.scheduleWorkerIdle()
              return url
            }
          } catch {
          }
          await new Promise((resolve) => setTimeout(resolve, 150))
        }
        throw new Error('转写模型加载超时')
      } catch (error) {
        child.kill()
        throw error
      }
    })()
    try {
      return await this.workerStart
    } finally {
      this.workerStart = null
    }
  }
  get storageDir() {
    return VOICE_DIR
  }
  async hardware() {
    const list = cpus()
    const load = await sampleCpuLoad()
    let gpu = null
    try {
      const nvidia = await new Promise((resolve) => execFile('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], { windowsHide: true, timeout: 3_000 }, (error, out) => resolve(error ? '' : out.trim())))
      if (nvidia) gpu = nvidia.split("\n")[0]
    } catch {
      gpu = null
    }
    return {
      cpuModel: list[0]?.model?.trim() ?? '',
      threads: list.length,
      totalMemoryMB: Math.round(totalmem() / 1024 / 1024),
      freeMemoryMB: Math.round(freemem() / 1024 / 1024),
      cpuLoad: load,
      gpu
    }
  }
  async installedModels() {
    const out = new Set()
    for (const spec of VOICE_MODELS) {
      const present = spec.engine === 'transcribe' ? transcribeSupported() && await sharedModelPresent(spec) : await isFile(join(MODELS_DIR, spec.file))
      if (present) out.add(spec.id)
    }
    return out
  }
  async runtime() {
    return await runtimeReady(VOICE_DIR) ? { path: runtimeDir(VOICE_DIR), version: TRANSCRIBE_VERSION } : null
  }
  async managedBinary() {
    for (const name of BINARY_NAMES) {
      const path = join(BIN_DIR, name)
      if (await isFile(path)) return path
    }
    return null
  }
  async resolveBinary(settings) {
    if (settings?.binaryPath && await isFile(settings.binaryPath)) return { path: settings.binaryPath, source: 'custom' }
    const managed = await this.managedBinary()
    return managed ? { path: managed, source: 'managed' } : null
  }
  async resolveModel(settings, installed, engines = { whisper: true, transcribe: true }) {
    const chosen = settings?.model
    if (chosen?.kind === 'file') {
      const engine = /\.gguf$/i.test(chosen.path) ? 'transcribe' : 'whisper'
      return await isFile(chosen.path) ? { label: basename(chosen.path), path: chosen.path, catalogId: null, engine } : null
    }
    const usable = (spec2) => installed.has(spec2.id) && engines[spec2.engine ?? 'whisper']
    const id = chosen?.kind === 'catalog' && installed.has(chosen.id) ? chosen.id : ([...VOICE_MODELS].reverse().find(usable) ?? [...VOICE_MODELS].reverse().find((spec2) => installed.has(spec2.id)))?.id
    const spec = id ? voiceModelSpec(id) : void 0
    if (!spec) return null
    const engine = spec.engine ?? 'whisper'
    return { label: spec.name ?? spec.id, path: engine === 'transcribe' ? sharedModelPath(spec.file) : join(MODELS_DIR, spec.file), catalogId: spec.id, engine }
  }
  async resolveAll(settings) {
    const [installed, binary, runtime] = await Promise.all([this.installedModels(), this.resolveBinary(settings), this.runtime()])
    const model = await this.resolveModel(settings, installed, { whisper: !!binary, transcribe: !!runtime })
    const ready = !!model && (model.engine === 'transcribe' ? !!runtime : !!binary)
    return { installed, binary, runtime, model, ready }
  }
  async status() {
    const settings = await this.getSettings()
    const [hardware, resolved] = await Promise.all([this.hardware(), this.resolveAll(settings)])
    const { installed, binary, runtime, model, ready } = resolved
    const language = settings?.language ?? 'auto'
    return {
      hardware,
      candidates: recommendVoiceModel(hardware, installed, language, transcribeSupported()),
      binary,
      runtime,
      transcribeSupported: transcribeSupported(),
      model,
      language,
      ready,
      backend: model?.engine === 'transcribe' ? this.transcriber.backend : this.backend,
      storageDir: VOICE_DIR,
      download: this.progress
    }
  }
  async ready() {
    return (await this.resolveAll(await this.getSettings())).ready
  }
  async prepare() {
    try {
      const settings = await this.getSettings()
      const { binary, model, ready } = await this.resolveAll(settings)
      if (!ready || !model) return { ok: false, error: '请先准备转写程序和模型' }
      if (model.engine === 'transcribe') {
        this.stopWorker()
        await this.holdShared(model)
        await this.transcriber.load(model.path)
        return { ok: true }
      }
      this.transcriber.stop()
      await this.server(binary.path, model.path, settings?.language ?? 'auto')
      return { ok: true }
    } catch (error) {
      return { ok: false, error: String(error) }
    }
  }
  async plan(target) {
    try {
      let plan
      if (target.kind === 'runtime') {
        if (!transcribeSupported()) return { ok: false, error: '这台电脑的系统或处理器架构暂不支持新转写引擎' }
        plan = {
          planId: randomUUID(),
          target: { kind: 'runtime' },
          label: `transcribe.cpp ${TRANSCRIBE_VERSION}`,
          url: 'https://github.com/handy-computer/transcribe.cpp',
          bytes: TRANSCRIBE_RUNTIME_BYTES,
          sizeKnown: true,
          destination: runtimeDir(VOICE_DIR)
        }
      } else if (target.kind === 'model' && voiceModelSpec(target.id)?.engine === 'transcribe') {
        const spec = voiceModelSpec(target.id)
        if (!transcribeSupported()) return { ok: false, error: '这台电脑的系统或处理器架构暂不支持这个模型' }
        plan = {
          planId: randomUUID(),
          target: { kind: 'model', id: spec.id },
          label: spec.file,
          url: spec.url,
          bytes: spec.bytes,
          sizeKnown: true,
          destination: sharedModelPath(spec.file)
        }
      } else if (target.kind === 'model') {
        const spec = voiceModelSpec(target.id)
        if (!spec) return { ok: false, error: '未知的模型' }
        const url = `${VOICE_MODEL_BASE_URL}${spec.file}`
        const size = await headSize(url)
        plan = {
          planId: randomUUID(),
          target: { kind: 'model', id: spec.id },
          label: spec.file,
          url,
          bytes: size ?? spec.approxBytes,
          sizeKnown: size !== null,
          destination: join(MODELS_DIR, spec.file)
        }
      } else {
        const response = await fetch(WHISPER_RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } })
        if (!response.ok) return { ok: false, error: `查询 whisper.cpp 发布版本失败（HTTP ${response.status}）` }
        const latest = await response.json()
        const versionsResponse = await fetch(WHISPER_RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } })
        const versions = versionsResponse.ok ? await versionsResponse.json() : []
        const releases = [latest, ...versions.filter((r) => !r.prerelease && !r.draft && r.tag_name?.startsWith('v')), ...versions.filter((r) => !r.draft && !r.tag_name?.startsWith('v'))]
        const gpu = (await this.hardware()).gpu ?? ''
        const names = process.arch === 'arm64' ? ['whisper-bin-win-cpu-arm64.zip'] : /NVIDIA/i.test(gpu) ? ['whisper-cublas-12.4.0-bin-x64.zip', WHISPER_WINDOWS_ASSET] : [WHISPER_WINDOWS_ASSET]
        let selected
        for (const name of names) {
          for (const release2 of releases) {
            const asset2 = release2.assets?.find((item) => item.name === name)
            if (asset2 && whisperAssetSha256(release2.tag_name ?? '', asset2.name)) {
              selected = { release: release2, asset: asset2 }
              break
            }
          }
          if (selected) break
        }
        if (!selected) return { ok: false, error: '官方发布暂时没有可校验的转写程序，请稍后重试或指定已有程序' }
        const { release, asset } = selected
        plan = {
          planId: randomUUID(),
          target: { kind: 'binary' },
          label: `whisper.cpp ${release.tag_name ?? ''} · ${asset.name}`.trim(),
          url: asset.browser_download_url,
          bytes: asset.size,
          sizeKnown: true,
          destination: BIN_DIR
        }
        this.assets.set(plan.planId, { tag: release.tag_name ?? '', name: asset.name })
      }
      this.dropStalePlans()
      this.plans.set(plan.planId, { plan, createdAt: Date.now() })
      return { ok: true, plan }
    } catch (error) {
      return { ok: false, error: `无法连接下载服务器：${error instanceof Error ? error.message : String(error)}` }
    }
  }
  dropStalePlans() {
    for (const [id, pending] of this.plans) {
      if (Date.now() - pending.createdAt <= PLAN_TTL_MS) continue
      this.plans.delete(id)
      this.assets.delete(id)
    }
  }
  async download(planId) {
    const pending = this.plans.get(planId)
    if (!pending || Date.now() - pending.createdAt > PLAN_TTL_MS) return { ok: false, error: '下载确认已失效，请重新查看大小后再确认' }
    if (this.progress?.state === 'running') return { ok: false, error: '已有下载在进行' }
    this.plans.delete(planId)
    const asset = this.assets.get(planId)
    this.assets.delete(planId)
    const { plan } = pending
    this.abort = new AbortController()
    this.progress = { planId, label: plan.label, received: 0, total: plan.bytes, state: 'running' }
    const release = holdBusy(`download:${planId}`)
    void this.runDownload(plan, asset, this.abort.signal).finally(release)
    return { ok: true }
  }
  cancel() {
    this.abort?.abort()
  }
  async runDownload(plan, asset, signal) {
    if (plan.target.kind === 'runtime') return this.runRuntimeDownload(signal)
    const spec = plan.target.kind === 'model' ? voiceModelSpec(plan.target.id) : void 0
    const shared = spec?.engine === 'transcribe'
    const partDir = plan.target.kind === 'model' ? MODELS_DIR : VOICE_DIR
    let part = join(partDir, `${plan.target.kind === 'model' ? basename(plan.destination) : 'whisper-bin'}.part`)
    try {
      if (shared) part = await sharedPartPath(spec.file)
      else await mkdir(partDir, { recursive: true })
      const response = await fetch(plan.url, { signal })
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
      const total = Number(response.headers.get('content-length')) || plan.bytes
      if (plan.sizeKnown && total !== plan.bytes) throw new Error('下载大小与确认时不一致，请重新核实')
      if (plan.target.kind === 'binary' && total > MAX_BINARY_ZIP_BYTES) throw new Error('程序包大小异常，已停止')
      if (this.progress) this.progress.total = total
      const out = createWriteStream(part)
      let received = 0
      const digest = createHash('sha256')
      const counting = new TransformStream({
        transform: (chunk, controller) => {
          received += chunk.byteLength
          digest.update(chunk)
          if (plan.sizeKnown && received > plan.bytes) throw new Error('下载内容超过确认时的文件大小')
          if (plan.target.kind === 'binary' && received > MAX_BINARY_ZIP_BYTES) throw new Error('程序包超过 100 MiB 上限，已停止')
          if (this.progress) this.progress.received = received
          controller.enqueue(chunk)
        }
      })
      await pipeline(Readable.fromWeb(response.body.pipeThrough(counting)), out)
      if (this.progress) this.progress.received = received
      if (plan.sizeKnown && received !== plan.bytes) throw new Error('下载大小与确认时不一致，请重新核实')
      if (this.progress && this.progress.received < total) throw new Error('下载不完整')
      if (plan.target.kind === 'model') {
        const problem = voiceModelProblem(spec?.sha256, digest.digest('hex'))
        if (problem) throw new Error(problem)
        if (shared) await adoptSharedModel(spec, part)
        else await rename(part, plan.destination)
      } else {
        const problem = whisperAssetProblem(asset ? whisperAssetSha256(asset.tag, asset.name) : void 0, sha256Hex(await readFile(part)))
        if (problem) throw new Error(problem)
        if (this.workerStart) await this.workerStart.catch(() => void 0)
        if (this.worker) {
          const worker = this.worker.process
          this.worker.proxy.close()
          this.worker = null
          if (worker.exitCode === null) await new Promise((resolve) => {
            worker.once('exit', () => resolve())
            worker.kill()
          })
        }
        await installBinaryZip(part)
        await rm(part, { force: true })
      }
      if (this.progress) this.progress.state = 'done'
    } catch (error) {
      await rm(part, { force: true }).catch(() => void 0)
      if (this.progress) {
        this.progress.state = signal.aborted ? 'cancelled' : 'failed'
        this.progress.error = signal.aborted ? void 0 : error instanceof Error ? error.message : String(error)
      }
    } finally {
      this.abort = null
    }
  }
  async runRuntimeDownload(signal) {
    try {
      this.transcriber.stop()
      await installRuntime(VOICE_DIR, {
        signal,
        onBytes: (n) => {
          if (this.progress) this.progress.received += n
        }
      })
      if (this.progress) this.progress.state = 'done'
    } catch (error) {
      if (this.progress) {
        this.progress.state = signal.aborted ? 'cancelled' : 'failed'
        this.progress.error = signal.aborted ? void 0 : error instanceof Error ? error.message : String(error)
      }
    } finally {
      this.abort = null
    }
  }
  async transcribeLocal(model, wav, language) {
    const started = Date.now()
    try {
      this.stopWorker()
      await this.holdShared(model)
      const parts = []
      for (const pcm of splitPcm(wavToPcm(wav))) {
        if (!hasSpeech(pcm)) continue
        const result = await this.transcriber.transcribe(model.path, pcm, language)
        const piece = parseWhisperOutput(result.text)
        if (piece) parts.push(piece)
      }
      const text = parts.reduce((all, piece) => !all ? piece : /[A-Za-z0-9.,!?]$/.test(all) && /^[A-Za-z0-9]/.test(piece) ? `${all} ${piece}` : all + piece, '')
      if (!text) return { ok: false, error: '没有识别到内容，请靠近麦克风再试一次', empty: true }
      return { ok: true, text, elapsedMs: Date.now() - started }
    } catch (error) {
      return { ok: false, error: `转写失败：${error instanceof Error ? error.message : String(error)}` }
    }
  }
  async transcribe(wav, language, prompt) {
    if (!(wav instanceof Uint8Array) || wav.byteLength < 44) return { ok: false, error: '录音为空' }
    if (wav.byteLength > VOICE_MAX_WAV_BYTES) return { ok: false, error: '录音太长，请分段录制' }
    if (String.fromCharCode(...wav.subarray(0, 4)) !== 'RIFF') return { ok: false, error: '录音格式不对' }
    const settings = await this.getSettings()
    const { binary, model, ready } = await this.resolveAll(settings)
    if (!ready || !model) return { ok: false, error: '还没有准备好转写程序或模型，请在「设置 → 语音输入」里完成' }
    const lang = language ?? settings?.language ?? 'auto'
    // whisper 的引导语是它自己的风格提示，其他模型不传
    if (model.engine === 'transcribe') return this.transcribeLocal(model, wav, lang)
    this.transcriber.stop()
    const file = join(tmpdir(), `yan-voice-${randomUUID()}.wav`)
    const started = Date.now()
    try {
      const url = await this.server(binary.path, model.path, lang)
      if (url) {
        const form = new FormData()
        form.set('file', new Blob([new Uint8Array(wav).buffer], { type: 'audio/wav' }), 'dictation.wav')
        form.set('response_format', 'json')
        form.set('language', lang)
        // 服务端可能沿用上一次请求的 prompt，没有提示词时也显式清空
        form.set('prompt', prompt ?? '')
        const worker = this.worker
        if (!worker || worker.url !== url) throw new Error('本地转写服务已重启，请重试')
        const response = await fetch(`${url}/inference`, { method: 'POST', body: form, headers: { Authorization: `Bearer ${worker.token}` }, signal: AbortSignal.timeout(120_000) })
        if (!response.ok) throw new Error(`本地转写服务 HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`)
        const result = await response.json()
        this.scheduleWorkerIdle()
        const text2 = parseWhisperOutput(String(result.text ?? ''))
        if (!text2) return result.error ? { ok: false, error: result.error } : { ok: false, error: '没有识别到内容，请靠近麦克风再试一次', empty: true }
        return { ok: true, text: text2, elapsedMs: Date.now() - started }
      }
      await writeFile(file, wav)
      const seconds = (wav.byteLength - 44) / 32_000
      const threads = Math.max(1, Math.min(8, cpus().length - 1))
      const stdout = await new Promise((resolve, reject) => {
        execFile(
          binary.path,
          ['-m', model.path, '-f', file, '-l', lang, '-t', String(threads), '-nt', '-np', ...(prompt ? ['--prompt', prompt] : [])],
          {
            windowsHide: true,
            maxBuffer: 8 * 1024 * 1024,
            timeout: Math.round(seconds * 10_000) + 60_000,
            encoding: 'utf8'
          },
          (error, out, err) => error ? reject(new Error((err || error.message).toString().trim().split(/\r?\n/).slice(-3).join('\n'))) : resolve(out)
        )
      })
      const text = parseWhisperOutput(stdout)
      if (!text) return { ok: false, error: '没有识别到内容，请靠近麦克风再试一次', empty: true }
      return { ok: true, text, elapsedMs: Date.now() - started }
    } catch (error) {
      return { ok: false, error: `转写失败：${error instanceof Error ? error.message : String(error)}` }
    } finally {
      await rm(file, { force: true }).catch(() => void 0)
    }
  }
}
async function isFile(path) {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}
async function headSize(url) {
  try {
    const response = await fetch(url, { method: 'HEAD', redirect: 'follow' })
    const size = Number(response.headers.get('content-length'))
    return response.ok && size > 0 ? size : null
  } catch {
    return null
  }
}
async function sampleCpuLoad() {
  const snap = () => cpus().reduce(
    (acc, cpu) => {
      const t = cpu.times
      acc.idle += t.idle
      acc.total += t.user + t.nice + t.sys + t.idle + t.irq
      return acc
    },
    { idle: 0, total: 0 }
  )
  const a = snap()
  await new Promise((resolve) => setTimeout(resolve, 200))
  const b = snap()
  const total = b.total - a.total
  return total > 0 ? Math.max(0, Math.min(1, 1 - (b.idle - a.idle) / total)) : null
}
async function installBinaryZip(zipPath) {
  const packed = await readFile(zipPath)
  if (packed.length > MAX_BINARY_ZIP_BYTES) throw new Error('程序包超过 100 MiB 上限，已停止')
  const zip = new ZipReader(packed, MAX_BINARY_ZIP_BYTES)
  const wanted = zip.names().filter((name) => /\.(exe|dll)$/i.test(name) && !name.endsWith('/'))
  if (wanted.some((name) => (zip.entries.get(name)?.size ?? 0) > MAX_BINARY_ENTRY_BYTES)) throw new Error('程序包单个文件超过 64 MiB 上限，已停止')
  if (wanted.reduce((sum, name) => sum + (zip.entries.get(name)?.size ?? 0), 0) > 2 * MAX_BINARY_ZIP_BYTES) throw new Error('程序包解压后过大，已停止')
  if (!wanted.some((name) => /(^|\/)whisper-cli\.exe$/i.test(name))) throw new Error('程序包里没有 whisper-cli.exe')
  const staging = join(VOICE_DIR, `bin-${randomUUID()}`)
  await mkdir(staging, { recursive: true })
  try {
    for (const name of wanted) {
      const data = zip.read(name)
      if (data) await writeFile(join(staging, basename(name)), data)
    }
    const backup = join(VOICE_DIR, `bin-backup-${randomUUID()}`)
    let backedUp = false
    try {
      await rename(BIN_DIR, backup)
      backedUp = true
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    try {
      await rename(staging, BIN_DIR)
    } catch (error) {
      if (backedUp) await rename(backup, BIN_DIR)
      throw error
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => void 0)
    throw error
  }
  const leftovers = await readdir(VOICE_DIR).catch(() => [])
  for (const name of leftovers) {
    if (name.startsWith('bin-backup-')) await rm(join(VOICE_DIR, name), { recursive: true, force: true }).catch(() => void 0)
  }
}
async function cleanStaleParts(now = Date.now()) {
  const own = [join(VOICE_DIR, 'whisper-bin.part'), ...VOICE_MODELS.map((model) => join(MODELS_DIR, `${model.file}.part`))]
  for (const path of own) {
    const info = await stat(path).catch(() => null)
    if (info?.isFile() && now - info.mtimeMs > STALE_PART_MS) await rm(path, { force: true }).catch(() => void 0)
  }
}
export {
  cleanStaleParts,
  VoiceService,
  installBinaryZip,
  whisperAssetProblem,
  whisperAssetSha256
}

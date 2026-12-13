import { fork } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readTarGz } from './tar.mjs'

export const TRANSCRIBE_VERSION = '0.6.0'
// 运行时 = transcribe.cpp 的 JS 绑定 + Windows 原生库 + koffi（FFI），全部按 npm 发布的 sha512 锁定
export const TRANSCRIBE_PACKAGES = [
  { name: 'transcribe-cpp', url: 'https://registry.npmjs.org/transcribe-cpp/-/transcribe-cpp-0.6.0.tgz', bytes: 63_766, integrity: 'sha512-tWm0W3i+Z6momq8xEV303TdD2tUCfg7OCeZBZ/C3X/8YmQVE7ncjYkwFtYNAuigrT7/uOQQp7NP5A76VKZn0HQ==' },
  { name: '@transcribe-cpp/win32-x64-cpu-vulkan', url: 'https://registry.npmjs.org/@transcribe-cpp/win32-x64-cpu-vulkan/-/win32-x64-cpu-vulkan-0.6.0.tgz', bytes: 18_226_725, integrity: 'sha512-G9em/adZI7z/vvYcU1253b3qe2QaXvbKC9qqJCrAtXMFAEtAY/PFRdA64jIkiMETWamQ69FDDjhf9bfb9fQ51g==' },
  { name: 'koffi', url: 'https://registry.npmjs.org/koffi/-/koffi-3.5.0.tgz', bytes: 320_234, integrity: 'sha512-1csUJlk/M0evwpzrppEldrjExoNW+MHDOIfiunvNaWNL6bi9TlQxE/eUjKDSfKrW8Wy3QHjILd+1hYLh1dM5Lw==' },
  { name: '@koromix/koffi-win32-x64', url: 'https://registry.npmjs.org/@koromix/koffi-win32-x64/-/koffi-win32-x64-3.5.0.tgz', bytes: 447_704, integrity: 'sha512-eiQ6mC8nEPL9VzEk6PgvglH4CV/vEl0eSvkwGFg2XCTQeZ/9FpQBm5dB0kzCiiIfhfVdRrU4oHwi/AJRKHOUcg==' }
]
export const TRANSCRIBE_RUNTIME_BYTES = TRANSCRIBE_PACKAGES.reduce((sum, item) => sum + item.bytes, 0)
const MAX_UNPACKED_BYTES = 128 * 1024 * 1024
const REQUIRED_FILES = [
  ['transcribe-cpp', 'dist', 'index.js'],
  ['@transcribe-cpp', 'win32-x64-cpu-vulkan', 'transcribe.dll'],
  ['koffi', 'index.js'],
  ['@koromix', 'koffi-win32-x64', 'win32_x64', 'koffi.node']
]
const WORKER_IDLE_MS = 10 * 60_000
const REQUEST_TIMEOUT_MS = 120_000
const WORKER = join(dirname(fileURLToPath(import.meta.url)), 'transcribe-worker.mjs')

export const transcribeSupported = () => process.platform === 'win32' && process.arch === 'x64'

export function runtimeDir(voiceDir) {
  return join(voiceDir, 'transcribe', TRANSCRIBE_VERSION)
}

export async function runtimeReady(voiceDir) {
  if (!transcribeSupported()) return false
  const root = join(runtimeDir(voiceDir), 'node_modules')
  for (const parts of REQUIRED_FILES) {
    try {
      if (!(await stat(join(root, ...parts))).isFile()) return false
    } catch {
      return false
    }
  }
  return true
}

export function integrityProblem(expected, bytes) {
  const [algorithm, digest] = String(expected ?? '').split('-', 2)
  if (algorithm !== 'sha512' || !digest) return '没有这个程序包的校验值，已中止下载'
  return createHash('sha512').update(bytes).digest('base64') === digest ? undefined : '程序包校验失败（SHA-512 不一致），已删除下载内容'
}

export function packageEntries(name, files) {
  const out = []
  for (const [path, data] of files) {
    if (!path.startsWith('package/')) continue
    const rel = normalize(path.slice('package/'.length))
    if (!rel || rel.startsWith('..') || rel.includes(`${sep}..${sep}`) || /^[a-zA-Z]:|^[\\/]/.test(rel)) throw new Error(`程序包 ${name} 含有越界路径`)
    out.push([join('node_modules', ...name.split('/'), rel), data])
  }
  if (!out.length) throw new Error(`程序包 ${name} 是空的`)
  return out
}

// 逐个下载、校验后整体换入，失败时保留旧运行时
export async function installRuntime(voiceDir, { signal, onBytes }) {
  const staging = join(voiceDir, 'transcribe', `staging-${randomUUID()}`)
  try {
    for (const item of TRANSCRIBE_PACKAGES) {
      const response = await fetch(item.url, { signal })
      if (!response.ok || !response.body) throw new Error(`${item.name}：HTTP ${response.status}`)
      const chunks = []
      let received = 0
      for await (const chunk of response.body) {
        received += chunk.byteLength
        if (received > item.bytes) throw new Error(`${item.name} 超过预期大小，已停止`)
        chunks.push(chunk)
        onBytes(chunk.byteLength)
      }
      const bytes = Buffer.concat(chunks)
      const problem = bytes.length === item.bytes ? integrityProblem(item.integrity, bytes) : `${item.name} 下载不完整`
      if (problem) throw new Error(problem)
      for (const [rel, data] of packageEntries(item.name, readTarGz(bytes, MAX_UNPACKED_BYTES))) {
        const target = join(staging, rel)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, data)
      }
    }
    const target = runtimeDir(voiceDir)
    await rm(target, { recursive: true, force: true })
    await rename(staging, target)
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
  // 旧版本运行时目录不再使用
  const root = join(voiceDir, 'transcribe')
  for (const name of await readdir(root).catch(() => [])) {
    if (name !== TRANSCRIBE_VERSION) await rm(join(root, name), { recursive: true, force: true }).catch(() => undefined)
  }
}

export function wavToPcm(wav) {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  let offset = 12
  let format = null
  while (offset + 8 <= wav.byteLength) {
    const id = String.fromCharCode(...wav.subarray(offset, offset + 4))
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ') format = { channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) }
    if (id === 'data') {
      if (!format || format.bits !== 16 || format.channels !== 1 || format.rate !== 16_000) throw new Error('录音须是 16 kHz 单声道 16 位 PCM')
      const count = Math.floor(Math.min(size, wav.byteLength - body) / 2)
      const pcm = new Float32Array(count)
      for (let i = 0; i < count; i++) pcm[i] = view.getInt16(body + i * 2, true) / 32768
      return pcm
    }
    offset = body + size + (size % 2)
  }
  throw new Error('录音格式不对')
}

// SenseVoice 单次最多 30 秒；桌面端已按停顿切成 ≤15 秒，这里只兜底手机端整段上传的长录音，在最后 8 秒里最安静的 20ms 处切
export function splitPcm(pcm, maxSeconds = 28, rate = 16_000) {
  const max = maxSeconds * rate
  const frame = rate / 50
  const out = []
  let start = 0
  while (pcm.length - start > max) {
    let best = start + max
    let quietest = Infinity
    for (let at = start + max - 8 * rate; at + frame <= start + max; at += frame) {
      let sum = 0
      for (let i = at; i < at + frame; i++) sum += pcm[i] * pcm[i]
      if (sum < quietest) {
        quietest = sum
        best = at + frame / 2
      }
    }
    out.push(pcm.subarray(start, best))
    start = best
  }
  out.push(pcm.subarray(start))
  return out
}

// 与桌面切段器同一门槛：累计不到 160ms 的声响按静音处理。模型遇到静音会编出字（SenseVoice 给 2 秒静音输出“我。”）
export function hasSpeech(pcm, rate = 16_000) {
  const frame = rate / 50
  let loud = 0
  for (let at = 0; at + frame <= pcm.length; at += frame) {
    let sum = 0
    for (let i = at; i < at + frame; i++) sum += pcm[i] * pcm[i]
    if (Math.sqrt(sum / frame) >= 0.006 && ++loud >= 8) return true
  }
  return false
}

export class TranscribeWorker {
  constructor(voiceDir) {
    this.voiceDir = voiceDir
  }
  child = null
  starting = null
  pending = new Map()
  idleTimer = null
  next = 0
  backend = 'unknown'

  stop() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    const child = this.child
    this.child = null
    if (child?.connected) child.disconnect()
    if (child && child.exitCode === null) setTimeout(() => child.exitCode === null && child.kill(), 2_000).unref?.()
  }

  scheduleIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => this.stop(), WORKER_IDLE_MS)
    this.idleTimer.unref?.()
  }

  start() {
    if (this.child) return Promise.resolve(this.child)
    this.starting ??= this.spawn().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  async spawn() {
    const child = fork(WORKER, [], {
      execPath: process.execPath,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', YAN_TRANSCRIBE_RUNTIME: runtimeDir(this.voiceDir) },
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true
    })
    let log = ''
    child.stderr?.on('data', (chunk) => {
      log = (log + chunk.toString()).slice(-4_000)
    })
    child.on('message', (message) => {
      const waiter = this.pending.get(message?.id)
      if (!waiter) return
      this.pending.delete(message.id)
      clearTimeout(waiter.timer)
      if (message.ok) waiter.resolve(message.value)
      else waiter.reject(new Error(message.error))
    })
    child.on('exit', (code, signalName) => {
      if (this.child === child) this.child = null
      const reason = code === 0 && !signalName ? '转写引擎已退出' : `转写引擎异常退出（${signalName ?? code}）。如果反复出现，请安装最新的 Microsoft Visual C++ 2015–2022 运行库（x64）后重试${log ? `：${log.trim().split('\n').slice(-2).join(' ')}` : ''}`
      for (const [id, waiter] of this.pending) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error(reason))
        this.pending.delete(id)
      }
    })
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('转写引擎启动超时')), 30_000)
      child.once('message', () => {
        clearTimeout(timer)
        resolve()
      })
      child.once('exit', () => {
        clearTimeout(timer)
        reject(new Error(`转写引擎启动失败${log ? `：${log.trim().split('\n').slice(-2).join(' ')}` : ''}`))
      })
    })
    this.child = child
    return child
  }

  async request(message) {
    const child = await this.start()
    const id = ++this.next
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error('转写超时'))
          this.stop()
        }, REQUEST_TIMEOUT_MS)
        this.pending.set(id, { resolve, reject, timer })
        child.send({ ...message, id })
      })
    } finally {
      this.scheduleIdle()
    }
  }

  async load(modelPath) {
    const info = await this.request({ type: 'load', path: modelPath })
    this.backend = String(info?.backend ?? '').toLowerCase().includes('cpu') ? 'cpu' : 'unknown'
  }

  transcribe(modelPath, pcm, language) {
    return this.request({ type: 'transcribe', path: modelPath, pcm, language })
  }
}

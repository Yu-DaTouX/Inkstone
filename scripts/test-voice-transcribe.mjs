import './lib/test-isolate.mjs'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { runSuite } from './lib/test-suite.mjs'

function tarGz(files) {
  const blocks = []
  for (const [name, body] of files) {
    const data = Buffer.from(body)
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, 'utf8')
    header.write('0000644\0', 100)
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
    header.write('        ', 148)
    header.write('0', 156)
    header.write('ustar\0', 257)
    let sum = 0
    for (const byte of header) sum += byte
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

function wav16k(samples) {
  const out = Buffer.alloc(44 + samples.length * 2)
  out.write('RIFF', 0)
  out.writeUInt32LE(36 + samples.length * 2, 4)
  out.write('WAVEfmt ', 8)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(16_000, 24)
  out.writeUInt32LE(32_000, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36)
  out.writeUInt32LE(samples.length * 2, 40)
  samples.forEach((s, i) => out.writeInt16LE(Math.round(s * 32767), 44 + i * 2))
  return new Uint8Array(out)
}

await runSuite(import.meta.url, async (ok) => {
  const source = readFileSync('integrations/voice-input/engine.mjs', 'utf8')
  const callback = source.split('\n').find(line => line.includes('(error, out, err) => error ? reject'))
  const simulate = new Function('reject', 'resolve', 'return ' + callback)(error => error.message, out => out)
  ok(simulate(new Error('fallback'), '', 'one\r\ntwo\r\nthree\r\nfour\r\n') === 'two\nthree\nfour', '本地转写失败只保留最后三行')
  ok(simulate(null, 'ok', 'noise') === 'ok', '成功输出不变')
  const root = mkdtempSync(join(tmpdir(), 'yan-voice-transcribe-'))
  const previous = process.env.YAN_SPEECH_DIR
  process.env.YAN_SPEECH_DIR = join(root, 'speech')
  try {
    const dir = join(process.cwd(), 'integrations', 'voice-input')
    const load = (name) => import(pathToFileURL(join(dir, name)).href)
    const [{ readTarGz }, tc, shared, catalog] = await Promise.all([load('tar.mjs'), load('transcribe-engine.mjs'), load('shared-models.mjs'), load('catalog.mjs')])

    {
      const files = readTarGz(tarGz([['package/package.json', '{"name":"x"}'], ['package/dist/index.js', 'export {}']]), 1 << 20)
      ok(files.get('package/dist/index.js')?.toString() === 'export {}' && files.size === 2, 'npm 包 tar.gz 能读出文件内容')
      const entries = tc.packageEntries('@scope/pkg', files)
      ok(entries.some(([rel]) => rel === join('node_modules', '@scope', 'pkg', 'dist', 'index.js')), '包内文件落到 node_modules/<包名> 下')
      let rejected = false
      try {
        tc.packageEntries('evil', new Map([['package/../../outside.txt', Buffer.from('x')]]))
      } catch {
        rejected = true
      }
      ok(rejected, '包内含 .. 越界路径时拒绝安装')
    }

    {
      const bytes = Buffer.from('runtime payload')
      const good = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
      ok(tc.integrityProblem(good, bytes) === undefined, 'sha512 一致时通过')
      ok(/SHA-512/.test(tc.integrityProblem(good, Buffer.from('tampered')) ?? ''), 'sha512 不一致时拒绝')
      ok(/校验值/.test(tc.integrityProblem(undefined, bytes) ?? ''), '没有校验值时拒绝')
      ok(tc.TRANSCRIBE_PACKAGES.every((item) => item.url.includes(tc.TRANSCRIBE_VERSION) || item.name === 'koffi' || item.name === '@koromix/koffi-win32-x64'), 'transcribe.cpp 两个包锁在同一版本')
    }

    {
      const samples = [0, 0.5, -0.5, 0.25]
      const pcm = tc.wavToPcm(wav16k(samples))
      ok(pcm.length === 4 && Math.abs(pcm[1] - 0.5) < 1e-3 && Math.abs(pcm[2] + 0.5) < 1e-3, '16 kHz 单声道 WAV 解成 float PCM')
      const stereo = wav16k(samples)
      new DataView(stereo.buffer).setUint16(22, 2, true)
      let refused = false
      try {
        tc.wavToPcm(stereo)
      } catch {
        refused = true
      }
      ok(refused, '非 16 kHz 单声道的录音明确报错')
    }

    {
      const rate = 16_000
      const pcm = new Float32Array(70 * rate).map((_, i) => (Math.floor(i / rate) % 10 === 7 ? 0 : 0.3 * Math.sin(i / 7)))
      const parts = tc.splitPcm(pcm)
      ok(parts.length === 3 && parts.every((part) => part.length <= 28 * rate), '70 秒手机录音切成不超过 28 秒的段', JSON.stringify(parts.map((part) => part.length / rate)))
      ok(parts.reduce((sum, part) => sum + part.length, 0) === pcm.length, '切段不丢样本')
      const cut = parts[0].length / rate
      ok(cut > 27 && cut < 28, '切点落在最后 8 秒里的静音处', String(cut))
      ok(tc.splitPcm(new Float32Array(15 * rate)).length === 1, '短录音不切')
      ok(!tc.hasSpeech(new Float32Array(2 * rate)) && !tc.hasSpeech(pcm.slice(7 * rate, 8 * rate)), '纯静音段不送去转写')
      ok(tc.hasSpeech(pcm.subarray(0, rate)), '有声音的段照常转写')
    }

    {
      const spec = catalog.voiceModelSpec('sensevoice-small')
      const testSpec = { ...spec, bytes: 5 }
      const partA = await shared.sharedPartPath(spec.file)
      writeFileSync(partA, 'model')
      await shared.adoptSharedModel(testSpec, partA)
      const target = shared.sharedModelPath(spec.file)
      ok(readFileSync(target, 'utf8') === 'model' && !existsSync(partA), '校验后的模型落到共享目录的正式文件名')
      const partB = await shared.sharedPartPath(spec.file)
      writeFileSync(partB, 'other')
      await shared.adoptSharedModel(testSpec, partB)
      ok(readFileSync(target, 'utf8') === 'model' && !existsSync(partB), '另一方已装好同一模型时保留现有文件，不覆盖')
      const sidecar = JSON.parse(readFileSync(`${target}.json`, 'utf8'))
      ok(sidecar.format === 1 && sidecar.sha256 === spec.sha256 && sidecar.source.revision === spec.revision, '写入模型说明，含来源提交与摘要')
      writeFileSync(join(process.env.YAN_SPEECH_DIR, 'holders', 'yantai-ime.json'), JSON.stringify({ format: 1, app: 'yantai-ime', models: ['x.gguf'] }))
      await shared.holdSharedModel('Qwen3-ASR-0.6B-Q8_0.gguf')
      const holders = JSON.parse(readFileSync(join(process.env.YAN_SPEECH_DIR, 'holders', 'inkstone.json'), 'utf8'))
      ok(JSON.stringify(holders.models) === JSON.stringify(['Qwen3-ASR-0.6B-Q8_0.gguf', 'SenseVoiceSmall-Q8_0.gguf']), '砚只记自己的 holders 文件', JSON.stringify(holders))
      ok(JSON.parse(readFileSync(join(process.env.YAN_SPEECH_DIR, 'holders', 'yantai-ime.json'), 'utf8')).models[0] === 'x.gguf', '不改动输入法的 holders')
      ok(JSON.parse(readFileSync(join(process.env.YAN_SPEECH_DIR, 'speech-store.json'), 'utf8')).format === 1, '共享目录标明格式 1')
      ok(!readdirSync(join(process.env.YAN_SPEECH_DIR, 'holders')).some((name) => name.endsWith('.tmp')), '原子写入不留临时文件')
      writeFileSync(join(process.env.YAN_SPEECH_DIR, 'speech-store.json'), '{"format":2}')
      let blocked = false
      try {
        await shared.holdSharedModel('y.gguf')
      } catch {
        blocked = true
      }
      ok(blocked, '遇到不认识的目录格式时不写入')
    }

    {
      const hw = { threads: 16, freeMemoryMB: 16_000, cpuLoad: 0.1 }
      const pick = (language, available) => catalog.recommendVoiceModel(hw, new Set(), language, available).find((item) => item.recommended)?.spec.id
      ok(pick('zh', true) === 'sensevoice-small' && pick('auto', true) === 'sensevoice-small', '中文与自动语言推荐 SenseVoice')
      ok(pick('en', true) === 'large-v3-turbo-q5_0', '固定英文仍推荐 whisper')
      ok(!catalog.recommendVoiceModel(hw, new Set(), 'zh', false).some((item) => item.spec.engine === 'transcribe'), '不支持的平台不列出 transcribe.cpp 模型')
      ok(catalog.VOICE_MODELS.filter((spec) => spec.engine === 'transcribe').every((spec) => spec.url === `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${spec.file}` && /^[0-9a-f]{40}$/.test(spec.revision) && spec.bytes > 0), 'transcribe.cpp 模型按固定提交下载并锁定大小')
    }

    ok((await tc.runtimeReady(join(root, 'voice'))) === false, '没装运行时时判为未就绪')
  } finally {
    if (previous === undefined) delete process.env.YAN_SPEECH_DIR
    else process.env.YAN_SPEECH_DIR = previous
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

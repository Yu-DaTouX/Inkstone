import './lib/test-isolate.mjs'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

const RATE = 16_000

function seeded(seed) {
  let x = seed
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648
    return x / 2147483648 - 0.5
  }
}

function track(parts, seed = 7) {
  const random = seeded(seed)
  const total = parts.reduce((sum, [, seconds]) => sum + Math.round(seconds * RATE), 0)
  const out = new Float32Array(total)
  let at = 0
  for (const [kind, seconds] of parts) {
    const n = Math.round(seconds * RATE)
    for (let i = 0; i < n; i++) {
      const noise = random() * 0.004
      out[at + i] = kind === 'speech' ? 0.2 * Math.sin((2 * Math.PI * 220 * i) / RATE) + noise : noise
    }
    at += n
  }
  return out
}

function feed(segmenter, audio, chunk = 1600) {
  const segments = []
  for (let i = 0; i < audio.length; i += chunk) segments.push(...segmenter.push(audio.subarray(i, i + chunk)))
  const last = segmenter.finish()
  if (last) segments.push(last)
  return segments
}

function loudSeconds(segment) {
  let loud = 0
  for (const s of segment) if (Math.abs(s) > 0.05) loud++
  return loud / RATE
}

await runSuite(import.meta.url, async (ok) => {
  const mod = await importTestBundle({ entryPoints: [join(process.cwd(), 'src', 'shared', 'voice-segmenter.ts')] })
  const { VoiceSegmenter, VoiceResampler, voicePrompt } = mod

  {
    const audio = track([['silence', 0.5], ['speech', 3.5], ['silence', 0.6], ['speech', 2], ['silence', 0.3]])
    const segments = feed(new VoiceSegmenter(), audio)
    ok(segments.length === 2, '说满 3 秒后遇到 0.6 秒停顿就在停顿处切成两段', String(segments.length))
    const loud = segments.map(loudSeconds)
    ok(loud[0] > 2 && loud[0] < 3.5 && loud[1] > 1.1 && loud[1] < 2, '切点落在停顿里，没有把说话切到另一段', JSON.stringify(loud))
  }

  {
    const audio = track([['speech', 1.2], ['silence', 0.6], ['speech', 1.2], ['silence', 0.2]])
    const segments = feed(new VoiceSegmenter(), audio)
    ok(segments.length === 1, '不满 3 秒时短停顿不切，整段合并转写', String(segments.length))
  }

  {
    const segmenter = new VoiceSegmenter()
    const audio = track([['silence', 0.5], ['speech', 2]])
    for (let i = 0; i < audio.length; i += 1600) segmenter.push(audio.subarray(i, i + 1600))
    const frames = segmenter.pendingFrames
    const first = segmenter.peek()
    const second = segmenter.peek()
    ok(first && second && first.length === second.length && loudSeconds(first) > 1.5, '说话中途可反复预览当前段，包含已说的内容', JSON.stringify({ first: first?.length, second: second?.length }))
    const final = segmenter.finish()
    ok(segmenter.pendingFrames === 0 && frames > 0 && final && final.length === first.length, '预览不消耗缓冲，正式段与最后一次预览的音频一致', JSON.stringify({ frames, final: final?.length }))
    ok(new VoiceSegmenter().peek() === null && (() => { const quiet = new VoiceSegmenter(); quiet.push(track([['silence', 1]])); return quiet.peek() === null })(), '没有说话时不产生预览')
  }

  {
    const segments = feed(new VoiceSegmenter(), track([['silence', 10]]))
    ok(segments.length === 0, '只有底噪的录音不产生任何转写段', String(segments.length))
  }

  {
    const segments = feed(new VoiceSegmenter(), track([['silence', 1], ['speech', 0.06], ['silence', 1]]))
    ok(segments.length === 0, '不到 160 毫秒的短促声响当作噪声丢弃', String(segments.length))
  }

  {
    const audio = track([['speech', 20], ['silence', 0.2]])
    const segments = feed(new VoiceSegmenter(), audio)
    ok(segments.length >= 2 && segments.every((segment) => segment.length <= RATE * 15.5), '一直不停顿时最长 15 秒强制切段', JSON.stringify(segments.map((s) => s.length / RATE)))
  }

  {
    const segments = feed(new VoiceSegmenter(), track([['silence', 0.2], ['speech', 0.4], ['silence', 0.2]]))
    const segment = segments[0]
    ok(segments.length === 1 && segment.length >= RATE * 1.2, '短句补足到至少 1.2 秒，避免 whisper 拒收过短音频', String(segment?.length))
    const tail = segment ? segment.subarray(segment.length - RATE / 4) : new Float32Array(1)
    ok(tail.every((s) => s === 0), '每段末尾补 250 毫秒静音，最后一个字不被吞掉')
  }

  {
    const audio = track([['silence', 6], ['speech', 1], ['silence', 0.3]])
    const segments = feed(new VoiceSegmenter(), audio)
    ok(segments.length === 1 && segments[0].length < RATE * 2.5, '开头长时间静音被裁掉，只保留说话前后的少量余量', String(segments[0]?.length / RATE))
  }

  {
    const resampler = new VoiceResampler(48_000)
    let total = 0
    for (let i = 0; i < 10; i++) total += resampler.push(new Float32Array(4801)).length
    ok(Math.abs(total - 16_003) <= 1, '48k 降到 16k 跨块累计长度正确', String(total))
    const same = new Float32Array([1, 2, 3])
    ok(new VoiceResampler(16_000).push(same) === same, '已是 16k 时原样返回')
  }

  ok(voicePrompt('auto') === undefined && voicePrompt('en') === undefined, '自动语言和英文不给提示词')
  ok(voicePrompt('zh') === '以下是普通话的句子。', '中文用简体带标点的引导语')
})

export const VOICE_SAMPLE_RATE = 16_000

const FRAME = 320
const FRAME_MS = 20

export interface VoiceSegmenterOptions {
  minSeconds?: number
  maxSeconds?: number
  pauseMs?: number
  minSpeechMs?: number
}

interface Frame {
  rms: number
  speech: boolean
}

// 切点按停顿找，不按固定时长：硬切会把词切成两半，两段各自转写时交界处最容易错字、重复
export class VoiceSegmenter {
  private readonly minFrames: number
  private readonly maxFrames: number
  private readonly pauseFrames: number
  private readonly minSpeechFrames: number
  private samples: number[] = []
  private frames: Frame[] = []
  private partial: number[] = []
  private recent: number[] = []

  constructor(options: VoiceSegmenterOptions = {}) {
    this.minFrames = Math.round(((options.minSeconds ?? 3) * 1000) / FRAME_MS)
    this.maxFrames = Math.round(((options.maxSeconds ?? 15) * 1000) / FRAME_MS)
    this.pauseFrames = Math.round((options.pauseMs ?? 400) / FRAME_MS)
    this.minSpeechFrames = Math.round((options.minSpeechMs ?? 160) / FRAME_MS)
  }

  push(chunk: Float32Array): Float32Array[] {
    const out: Float32Array[] = []
    for (let i = 0; i < chunk.length; i++) {
      this.partial.push(chunk[i])
      if (this.partial.length < FRAME) continue
      const frame = this.partial
      this.partial = []
      this.addFrame(frame)
      const segment = this.cutIfReady()
      if (segment) out.push(segment)
    }
    return out
  }

  get pendingFrames(): number {
    return this.frames.length
  }

  // 只拷贝当前尚未切出的一段供预览转写，不动内部缓冲，正式切点不受影响
  peek(): Float32Array | null {
    if (!this.frames.some((frame) => frame.speech)) return null
    return prepareSegment(this.samples, this.frames, this.minSpeechFrames)
  }

  finish(): Float32Array | null {
    if (this.partial.length) {
      const tail = this.partial
      this.partial = []
      while (tail.length < FRAME) tail.push(0)
      this.addFrame(tail)
    }
    return this.take(this.frames.length)
  }

  private addFrame(frame: number[]): void {
    let sum = 0
    for (const s of frame) sum += s * s
    const rms = Math.sqrt(sum / frame.length)
    this.recent.push(rms)
    if (this.recent.length > 250) this.recent.shift()
    this.frames.push({ rms, speech: rms >= speechThreshold(this.recent) })
    for (const s of frame) this.samples.push(s)
  }

  private cutIfReady(): Float32Array | null {
    const count = this.frames.length
    if (!this.frames.some((frame) => frame.speech)) {
      // 长时间不说话时只留最近一小段，避免静音一直攒着最后整段送去转写
      if (count >= 100) this.drop(count - 15)
      return null
    }
    let silent = 0
    while (silent < count && !this.frames[count - 1 - silent].speech) silent++
    if (count >= this.minFrames && silent >= this.pauseFrames) return this.take(count - Math.floor(silent / 2))
    if (count < this.maxFrames) return null
    const from = Math.max(0, count - 150)
    let quietest = count - 1
    for (let i = from; i < count; i++) if (this.frames[i].rms < this.frames[quietest].rms) quietest = i
    return this.take(Math.max(1, quietest + 1))
  }

  private drop(frames: number): void {
    this.frames.splice(0, frames)
    this.samples.splice(0, frames * FRAME)
  }

  private take(frames: number): Float32Array | null {
    const head = this.frames.slice(0, frames)
    const audio = this.samples.slice(0, frames * FRAME)
    this.drop(frames)
    return prepareSegment(audio, head, this.minSpeechFrames)
  }
}

function speechThreshold(recent: number[]): number {
  const sorted = [...recent].sort((a, b) => a - b)
  const floor = sorted[Math.floor(sorted.length * 0.1)] ?? 0
  // 上限防止长时间不停顿的说话把底噪估计抬到语音电平，反把说话当成静音丢掉
  return Math.max(0.006, Math.min(floor * 3, 0.03))
}

// 只剩噪声的段直接丢弃：whisper 遇到静音或底噪容易凭空编出整句话
function prepareSegment(audio: number[], frames: Frame[], minSpeechFrames: number): Float32Array | null {
  const speech = frames.filter((frame) => frame.speech).length
  if (speech < minSpeechFrames) return null
  const first = frames.findIndex((frame) => frame.speech)
  let last = frames.length - 1
  while (last > first && !frames[last].speech) last--
  const margin = 10
  const start = Math.max(0, first - margin) * FRAME
  const end = Math.min(frames.length, last + 1 + margin) * FRAME
  const tail = VOICE_SAMPLE_RATE / 4
  const length = Math.max(end - start + tail, Math.round(VOICE_SAMPLE_RATE * 1.2))
  const out = new Float32Array(length)
  out.set(audio.slice(start, end))
  return out
}

export class VoiceResampler {
  private position = 0

  constructor(private readonly rate: number) {}

  push(input: Float32Array): Float32Array {
    if (this.rate === VOICE_SAMPLE_RATE) return input
    const step = this.rate / VOICE_SAMPLE_RATE
    const out: number[] = []
    while (this.position < input.length) {
      out.push(input[Math.floor(this.position)])
      this.position += step
    }
    this.position -= input.length
    return Float32Array.from(out)
  }
}

// 实测 whisper base：把已识别的上文当提示词时，50 字甚至 20 字都会触发提前结束或重复（整段只剩"谢谢"），
// 所以只用固定的风格引导语：whisper 的中文输出常混入繁体、缺标点，用一句简体带标点的话示范风格
export function voicePrompt(language: string | undefined): string | undefined {
  return language === 'zh' ? '以下是普通话的句子。' : undefined
}

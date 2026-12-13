// 小文件默认会被内联成 data: URL，而 CSP 只允许 'self' 脚本，worklet 会加载失败
import workletUrl from './voice-capture.worklet.js?url&no-inline'
import { VOICE_SAMPLE_RATE } from '../../../../../shared/voice-segmenter'

export interface VoiceCapture {
  sampleRate: number
  start(): Promise<void>
  stop(): Promise<void>
}

export async function openVoiceCapture(stream: MediaStream, onChunk: (chunk: Float32Array) => void): Promise<VoiceCapture> {
  const context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE })
  const source = context.createMediaStreamSource(stream)
  const muted = context.createGain()
  muted.gain.value = 0
  muted.connect(context.destination)
  const close = (): void => {
    source.disconnect()
    muted.disconnect()
    void context.close()
  }
  try {
    await context.audioWorklet.addModule(workletUrl)
    const node = new AudioWorkletNode(context, 'yan-voice-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' })
    let flushed: (() => void) | null = null
    node.port.onmessage = (event: MessageEvent) => {
      if (event.data instanceof Float32Array) onChunk(event.data)
      else if (event.data === 'flushed') flushed?.()
    }
    source.connect(node)
    node.connect(muted)
    return {
      sampleRate: context.sampleRate,
      start: () => context.resume(),
      stop: async () => {
        source.disconnect()
        await new Promise<void>((resolve) => {
          flushed = resolve
          node.port.postMessage('flush')
          window.setTimeout(resolve, 300)
        })
        node.port.onmessage = null
        node.disconnect()
        close()
      }
    }
  } catch (error) {
    console.warn('[voice] AudioWorklet unavailable, falling back to ScriptProcessorNode', error)
  }
  const processor = context.createScriptProcessor(4096, 1, 1)
  processor.onaudioprocess = (event) => onChunk(new Float32Array(event.inputBuffer.getChannelData(0)))
  source.connect(processor)
  processor.connect(muted)
  return {
    sampleRate: context.sampleRate,
    start: () => context.resume(),
    stop: async () => {
      processor.onaudioprocess = null
      processor.disconnect()
      close()
    }
  }
}

class YanVoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(1600)
    this.length = 0
    this.port.onmessage = (event) => {
      if (event.data !== 'flush') return
      this.flush()
      this.port.postMessage('flushed')
    }
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      this.buffer[this.length++] = channel[i]
      if (this.length === this.buffer.length) this.flush()
    }
    return true
  }

  flush() {
    if (!this.length) return
    const chunk = this.buffer.slice(0, this.length)
    this.length = 0
    this.port.postMessage(chunk, [chunk.buffer])
  }
}

registerProcessor('yan-voice-capture', YanVoiceCapture)

// 向宿主申报「后台有活在跑」：宿主据此暂停空闲回收。心跳停了或超上限宿主会自行回收，所以崩溃/遗忘清除不会永远占着。
const BEAT_MS = 20_000
const holds = new Set()
let timer

function send(busy) {
  if (process.connected) process.send?.({ type: 'busy', busy })
}

export function holdBusy(key) {
  holds.add(key)
  send(true)
  timer ??= setInterval(() => send(true), BEAT_MS)
  timer.unref?.()
  return () => {
    if (!holds.delete(key) || holds.size) return
    clearInterval(timer)
    timer = undefined
    send(false)
  }
}

type ActivateListener = (ownerKey: string, terminalId: string) => boolean

// 打开面板后标签列表异步到达，只重放最近一次尚未选中的请求。
let pending: { ownerKey: string; terminalId: string; expires: number } | undefined

function deliver(listener: ActivateListener): void {
  const request = pending
  if (!request) return
  if (Date.now() >= request.expires || listener(request.ownerKey, request.terminalId)) {
    if (pending === request) pending = undefined
  }
}

const listeners = new Set<ActivateListener>()

export function onActivateTerminal(listener: ActivateListener): () => void {
  listeners.add(listener)
  deliver(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function activateTerminal(ownerKey: string, terminalId: string): void {
  pending = { ownerKey, terminalId, expires: Date.now() + 15_000 }
  for (const listener of listeners) deliver(listener)
}

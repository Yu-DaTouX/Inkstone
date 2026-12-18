import { MAX_TERMINAL_TABS } from './terminal-tabs'

export interface TerminalTabRequest {
  ownerKey: string
  terminalId: string
}

type TerminalTabRequestListener = (request: TerminalTabRequest) => void

const listeners = new Set<TerminalTabRequestListener>()
const pending: TerminalTabRequest[] = []

export function onTerminalTabRequest(listener: TerminalTabRequestListener): () => void {
  listeners.add(listener)
  if (pending.length > 0) {
    const queued = pending.splice(0)
    for (const request of queued) listener(request)
  }
  return () => {
    listeners.delete(listener)
  }
}

export function forgetTerminalRequest(id: string): void {
  for (let i = pending.length - 1; i >= 0; i--) {
    if (pending[i].terminalId === id) pending.splice(i, 1)
  }
}

export function requestTerminalTab(request: TerminalTabRequest): void {
  if (listeners.size === 0) {
    const duplicate = pending.findIndex(item => item.ownerKey === request.ownerKey && item.terminalId === request.terminalId)
    if (duplicate >= 0) pending.splice(duplicate, 1)
    if (pending.length >= MAX_TERMINAL_TABS) pending.shift()
    pending.push(request)
    return
  }
  for (const listener of listeners) listener(request)
}

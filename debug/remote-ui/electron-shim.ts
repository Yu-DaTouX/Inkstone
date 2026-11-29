type Listener = (event: unknown, ...args: unknown[]) => void

const listeners = new Map<string, Set<Listener>>()
let source: EventSource | null = null

function connectPush(): void {
  if (source) return
  source = new EventSource('/bridge/push')
  source.onmessage = (event) => {
    let message: unknown
    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }
    for (const listener of listeners.get('yan:push') ?? []) listener({}, message)
  }
}

async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const response = await fetch('/bridge/invoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channel, args })
  })
  const body = await response.json().catch(() => null) as { ok?: boolean; data?: unknown; error?: string } | null
  if (!body?.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
  return body.data
}

export const ipcRenderer = {
  invoke,
  on(channel: string, listener: Listener) {
    let set = listeners.get(channel)
    if (!set) listeners.set(channel, (set = new Set()))
    set.add(listener)
    if (channel === 'yan:push') connectPush()
    return ipcRenderer
  },
  removeListener(channel: string, listener: Listener) {
    listeners.get(channel)?.delete(listener)
    return ipcRenderer
  },
  send(channel: string, ...args: unknown[]) {
    ;(globalThis as { __bridgeSends?: unknown[] }).__bridgeSends?.push([channel, ...args])
  }
}

export const contextBridge = {
  exposeInMainWorld(name: string, api: unknown) {
    ;(window as unknown as Record<string, unknown>)[name] = api
  }
}

export const webUtils = {
  getPathForFile: () => ''
}

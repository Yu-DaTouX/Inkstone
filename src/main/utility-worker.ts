import type { UtilityProcess } from 'electron'

export interface WorkerRequest<T> {
  owner: UtilityProcess
  settle: (value: T) => void
  fail: (error: Error) => void
  detach?: () => void
}

export function createWorkerRequests<T, Entry extends WorkerRequest<T> = WorkerRequest<T>>() {
  const entries = new Map<string, Entry>()

  function get(id: string, owner?: UtilityProcess): Entry | undefined {
    const entry = entries.get(id)
    if (entry && (!owner || entry.owner === owner)) return entry
  }

  function take(id: unknown, owner?: UtilityProcess): Entry | undefined {
    if (typeof id !== 'string') return
    const entry = get(id, owner)
    if (!entry) return
    entries.delete(id)
    entry.detach?.()
    return entry
  }

  return {
    add: (id: string, entry: Entry) => entries.set(id, entry),
    hasPending: () => entries.size > 0,
    get,
    take,
    fail(owner: UtilityProcess | undefined, error: () => Error) {
      for (const id of entries.keys()) take(id, owner)?.fail(error())
    }
  }
}

export function createUtilityWorker<Message>(options: {
  path: () => string
  serviceName: string
  exitedMessage: () => string
  idleMs?: number
  hasPending?: () => boolean
  onMessage: (proc: UtilityProcess, message: Message) => void
  onExit: (proc: UtilityProcess) => void
}) {
  const idleMs = options.idleMs ?? 10_000
  let child: UtilityProcess | null = null
  let starting: Promise<UtilityProcess> | null = null
  let generation = 0
  let idleTimer: ReturnType<typeof setTimeout> | undefined

  function cancelIdle(): void {
    clearTimeout(idleTimer)
    idleTimer = undefined
  }

  function stop(): void {
    const victim = child
    child = null
    cancelIdle()
    try {
      victim?.kill()
    } catch {
      // The worker may have exited before kill reached it.
    }
  }

  async function ensure(): Promise<UtilityProcess> {
    if (child) return child
    if (starting) return starting
    const born = generation
    const launch = (async () => {
      const { utilityProcess } = await import('electron')
      if (born !== generation) throw new Error(options.exitedMessage())
      const spawned = utilityProcess.fork(options.path(), [], {
        serviceName: options.serviceName,
        execArgv: ['--optimize-for-size'],
        stdio: 'ignore'
      })
      spawned.on('message', (message: Message) => options.onMessage(spawned, message))
      spawned.once('exit', () => {
        if (child === spawned) child = null
        options.onExit(spawned)
      })
      child = spawned
      return spawned
    })()
    starting = launch
    try {
      return await launch
    } finally {
      if (starting === launch) starting = null
    }
  }

  return {
    ensure,
    cancelIdle,
    armIdle() {
      cancelIdle()
      if (options.hasPending?.() === false) idleTimer = setTimeout(stop, idleMs)
    },
    isCurrent: (proc: UtilityProcess) => child === proc,
    stopIfCurrent(proc: UtilityProcess) {
      if (child === proc) stop()
    },
    dispose() {
      generation++
      starting = null
      stop()
    }
  }
}

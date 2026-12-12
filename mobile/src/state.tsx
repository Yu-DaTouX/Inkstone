import { pick } from '../../src/shared/ui-lang'
import { AppState } from 'react-native'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { RemoteEventEnvelope, RemoteNotice, RemotePendingQuestion, RemoteInfo, RemoteModel, RemoteSessionStats } from '../../src/shared/remote-protocol'
import { RemoteClient, RemoteEventStream, RemoteHttpError, type Connection, type RemoteProject, type SessionListItem, type StreamState } from './api/client'
import { deviceInfo, readMarks, writeMarks, type ReadMark } from './device'
import { saveConnection } from './storage'
import { SessionOutbox } from './sessionOutbox'
import { planPreviews } from './previewPlan'
import { addNotice, type ShownNotice } from './activity'
import { parseLiveDelta, parseLiveMessage, type LiveDelta } from './liveText'
import type { HistoryMessage } from './api/client'

export interface RunnerInfo {
  runId: string
  sessionId?: string
  running: boolean
  waiting: boolean
  isActive?: boolean
  failed?: boolean
  model?: RemoteModel
  thinkingLevel?: string
  compacting?: boolean
  retry?: { attempt: number; maxAttempts: number }
}

interface RemoteState {
  client: RemoteClient
  outbox: SessionOutbox
  stream: StreamState
  sessions: SessionListItem[]
  projects: RemoteProject[]
  questions: RemotePendingQuestion[]
  runners: RunnerInfo[]
  activeSessionId: string | null
  info: RemoteInfo | null
  unread: Set<string>
  marksReady: boolean
  markRead(sessionId: string, message: ReadMark): void
  previews: Record<string, { text: string; role: string; at?: number; reply?: ReadMark }>
  error: string | null
  refresh(): Promise<void>
  latestStats(sessionId: string): RemoteSessionStats | undefined
  notices: ShownNotice[]
  onSessionEvent(sessionId: string, listener: (kinds: ReadonlySet<SessionEventKind>) => void): () => void
  onSessionLive(sessionId: string, listener: (event: SessionLiveEvent) => void): () => void
}

export type SessionLiveEvent = { delta: LiveDelta } | { message: HistoryMessage }

const Ctx = createContext<RemoteState | null>(null)

export function useRemote(): RemoteState {
  const value = useContext(Ctx)
  if (!value) throw new Error(pick('useRemote 必须在 RemoteProvider 里使用', 'useRemote must be used inside RemoteProvider'))
  return value
}

const MESSAGE_CHANNELS = new Set(['msg-add', 'msg-update', 'msg-remove', 'tool', 'session-title', 'queue'])

export type SessionEventKind = 'messages' | 'subagents' | 'stats' | 'jobs' | 'workflows'
const QUESTION_CHANNELS = new Set(['ui-request', 'ui-resolved', 'ui-deadline', 'approval', 'approval-close'])
const STATUS_CHANNELS = new Set(['state', 'runners', 'proc'])

function sessionOfEvent(event: RemoteEventEnvelope): string | null {
  const runtime = event.runtime as { sessionId?: unknown } | undefined
  if (typeof runtime?.sessionId === 'string') return runtime.sessionId
  const payload = event.payload as { sessionId?: unknown } | undefined
  return typeof payload?.sessionId === 'string' ? payload.sessionId : null
}

export function RemoteProvider({
  connection,
  onUnauthorized,
  children
}: {
  connection: Connection
  onUnauthorized: () => void
  children: ReactNode
}) {
  const client = useMemo(() => new RemoteClient(connection), [connection])
  const outbox = useMemo(() => new SessionOutbox(client), [client])
  const [stream, setStream] = useState<StreamState>('connecting')
  const [sessions, setSessions] = useState<SessionListItem[]>([])
  const [projects, setProjects] = useState<RemoteProject[]>([])
  const [questions, setQuestions] = useState<RemotePendingQuestion[]>([])
  const [runners, setRunners] = useState<RunnerInfo[]>([])
  useEffect(() => {
    if (stream === 'open') outbox.resume(runners)
  }, [outbox, stream, runners])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [info, setInfo] = useState<RemoteInfo | null>(null)
  const [marks, setMarks] = useState<Record<string, ReadMark>>({})
  const marksRef = useRef(marks)
  const [marksReady, setMarksReady] = useState(false)
  const markScope = `${connection.baseUrl}|${connection.deviceId}`
  const [previews, setPreviews] = useState<Record<string, { text: string; role: string; at?: number; reply?: ReadMark }>>({})
  const previewVersions = useRef(new Map<string, number>())
  const [error, setError] = useState<string | null>(null)
  const listeners = useRef(new Map<string, Set<(kinds: ReadonlySet<SessionEventKind>) => void>>())
  const eventKinds = useRef(new Map<string, Set<SessionEventKind>>())
  const liveListeners = useRef(new Map<string, Set<(event: SessionLiveEvent) => void>>())
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const statsBySession = useRef(new Map<string, RemoteSessionStats>())
  const [notices, setNotices] = useState<ShownNotice[]>([])

  useEffect(() => {
    let alive = true
    void readMarks(markScope).then((saved) => {
      if (!alive) return
      const next = { ...saved, _baseline: saved._baseline ?? { id: 'baseline', at: Date.now() } }
      marksRef.current = next; setMarks(next); setMarksReady(true)
      void writeMarks(markScope, next).catch(() => undefined)
    })
    return () => { alive = false }
  }, [markScope])

  const markRead = useCallback((sessionId: string, message: ReadMark) => {
    const old = marksRef.current[sessionId]
    if (!message.at || (old && old.at >= message.at)) return
    const next = { ...marksRef.current, [sessionId]: message }
    marksRef.current = next; setMarks(next)
    void writeMarks(markScope, next).catch(() => undefined)
  }, [markScope])

  const activeClient = useRef<RemoteClient | null>(null)
  const latest = useRef({ status: 0, info: 0, questions: 0 })
  useLayoutEffect(() => {
    activeClient.current = client
    return () => { activeClient.current = null }
  }, [client])
  const guard = useCallback(
    async (kind: keyof typeof latest.current, task: (current: () => boolean) => Promise<void>): Promise<void> => {
      if (activeClient.current !== client) return
      const request = ++latest.current[kind]
      const current = () => activeClient.current === client && latest.current[kind] === request
      try {
        await task(current)
        if (current()) setError(null)
      } catch (err) {
        if (!current()) return
        if (err instanceof RemoteHttpError && err.status === 401) onUnauthorized()
        else setError(err instanceof Error ? err.message : pick('请求失败', 'Request failed'))
      }
    },
    [client, onUnauthorized]
  )

  const refreshStatus = useCallback(
    () =>
      guard('status', async (current) => {
        const snapshot = await client.status()
        if (!current()) return
        const agent = snapshot.agent as { runners?: RunnerInfo[]; activeSessionId?: string | null } | undefined
        setRunners(agent?.runners ?? [])
        setActiveSessionId(agent?.activeSessionId ?? null)
        const list = snapshot.sessions as SessionListItem[] | undefined
        if (list) setSessions(list)
        if (Array.isArray(snapshot.projects)) setProjects(snapshot.projects as RemoteProject[])
      }),
    [client, guard]
  )

  const refreshInfo = useCallback(() => guard('info', async (current) => {
    const next = await client.info()
    if (!current()) return
    if (next.device && ['我的手机', '未命名设备'].includes(next.device.name)) {
      const device = await deviceInfo()
      if (!current()) return
      next.device = await client.renameDevice(device.name)
      if (!current()) return
    }
    setInfo(next)
    if (next.computer?.name || next.device?.name) await saveConnection({ ...connection, computerName: next.computer?.name ?? connection.computerName, deviceName: next.device?.name ?? connection.deviceName })
  }), [client, connection, guard])

  const previewFetchedAt = useRef(new Map<string, number>())
  const [previewTick, setPreviewTick] = useState(0)
  useEffect(() => {
    let cancelled = false
    const plan = planPreviews(sessions, previewVersions.current, previewFetchedAt.current, Date.now())
    const retry = plan.retryIn === null ? null : setTimeout(() => setPreviewTick((tick) => tick + 1), plan.retryIn + 20)
    const queue = plan.fetch.map((id) => sessions.find((session) => session.id === id)!)
    const work = async () => {
      while (queue.length && !cancelled) {
        const session = queue.shift()!
        try {
          previewFetchedAt.current.set(session.id, Date.now())
          const history = await client.history(session.id, 12)
          if (cancelled) return
          const last = [...history.messages].reverse().find((message) => (message.role === 'assistant' || message.role === 'user') && message.text?.trim())
          const reply = [...history.messages].reverse().find((message) => message.role === 'assistant' && message.text?.trim())
          setPreviews((current) => ({ ...current, [session.id]: { text: last?.text?.replace(/\s+/g, ' ').trim().slice(0, 180) ?? '', role: last?.role ?? '', at: last?.timestamp, reply: reply?.timestamp ? { id: reply.id, at: reply.timestamp } : undefined } }))
          previewVersions.current.set(session.id, session.lastActivityAt ?? session.updatedAt)
        } catch { }
      }
    }
    void Promise.all([work(), work(), work()])
    return () => { cancelled = true; if (retry) clearTimeout(retry) }
  }, [client, sessions, previewTick])

  const refreshQuestions = useCallback(() => guard('questions', async (current) => {
    const next = await client.questions()
    if (current()) setQuestions(next)
  }), [client, guard])

  const refresh = useCallback(async () => {
    const overview = Promise.all([refreshStatus(), refreshQuestions(), refreshInfo()])
    const all = new Set<SessionEventKind>(['messages', 'subagents'])
    for (const set of listeners.current.values()) for (const listener of set) listener(all)
    await overview
  }, [refreshStatus, refreshQuestions, refreshInfo])

  const debounce = useCallback((key: string, run: () => void) => {
    const existing = timers.current.get(key)
    if (existing) return
    timers.current.set(key, setTimeout(() => {
      timers.current.delete(key)
      run()
    }, 750))
  }, [])

  const notifySession = useCallback((sessionId: string, kind: SessionEventKind = 'messages') => {
    const kinds = eventKinds.current.get(sessionId) ?? new Set<SessionEventKind>()
    kinds.add(kind)
    eventKinds.current.set(sessionId, kinds)
    debounce(`session:${sessionId}`, () => {
      const fired = eventKinds.current.get(sessionId) ?? new Set<SessionEventKind>(['messages'])
      eventKinds.current.delete(sessionId)
      for (const listener of listeners.current.get(sessionId) ?? []) listener(fired)
    })
  }, [debounce])

  useEffect(() => {
    void refresh()
    let streamTimer: ReturnType<typeof setTimeout> | null = null
    const events = new RemoteEventStream(connection, {
      onState: (state) => {
        if (streamTimer) { clearTimeout(streamTimer); streamTimer = null }
        if (state === 'open') setStream(state)
        else streamTimer = setTimeout(() => { streamTimer = null; setStream(state) }, 1500)
        if (state === 'open') void refreshInfo()
      },
      onUnauthorized,
      onResync: () => void refresh(),
      onEvent: (event) => {
        if (QUESTION_CHANNELS.has(event.channel)) debounce('questions', () => void refreshQuestions())
        if (STATUS_CHANNELS.has(event.channel)) {
          debounce('status', () => void refreshStatus())
          const sessionId = sessionOfEvent(event)
          if (sessionId) notifySession(sessionId)
        }
        if (event.channel === 'stats') {
          const sessionId = sessionOfEvent(event)
          const stats = event.payload as RemoteSessionStats | undefined
          if (sessionId && stats && typeof stats.tokens === 'number') {
            statsBySession.current.set(sessionId, stats)
            notifySession(sessionId, 'stats')
          }
        }
        if (event.channel === 'notify') {
          const notice = event.payload as RemoteNotice | undefined
          if (notice && typeof notice.message === 'string' && notice.message) {
            const sessionId = sessionOfEvent(event)
            setNotices((current) => addNotice(current, sessionId && !notice.sessionId ? { ...notice, sessionId } : notice, Date.now()))
          }
        }
        if (event.channel === 'terminal-jobs') {
          for (const sessionId of listeners.current.keys()) notifySession(sessionId, 'jobs')
        }
        if (event.channel === 'workflow') {
          const sessionId = sessionOfEvent(event)
          if (sessionId) notifySession(sessionId, 'workflows')
        }
        if (event.channel === 'subagent') {
          const sessionId = sessionOfEvent(event)
          if (sessionId) notifySession(sessionId, 'subagents')
        }
        if (MESSAGE_CHANNELS.has(event.channel)) {
          const sessionId = sessionOfEvent(event)
          const live = sessionId ? liveListeners.current.get(sessionId) : undefined
          if (live?.size) {
            const delta = event.channel === 'msg-update' ? parseLiveDelta(event.payload) : null
            const message = event.channel === 'msg-add' ? parseLiveMessage(event.payload) : null
            if (delta) for (const listener of live) listener({ delta })
            if (message) for (const listener of live) listener({ message })
          }
          debounce('status', () => void refreshStatus())
          if (sessionId) notifySession(sessionId)
        }
      }
    })
    events.start()
    const resume = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return
      events.wake()
      debounce('status', () => void refreshStatus())
      debounce('questions', () => void refreshQuestions())
    })
    return () => {
      latest.current.status++
      latest.current.info++
      latest.current.questions++
      if (streamTimer) clearTimeout(streamTimer)
      resume.remove()
      events.stop()
      for (const timer of timers.current.values()) clearTimeout(timer)
      timers.current.clear()
    }
  }, [connection, debounce, notifySession, onUnauthorized, refresh, refreshInfo, refreshQuestions, refreshStatus])

  const latestStats = useCallback((sessionId: string) => statsBySession.current.get(sessionId), [])

  const onSessionEvent = useCallback((sessionId: string, listener: (kinds: ReadonlySet<SessionEventKind>) => void) => {
    const set = listeners.current.get(sessionId) ?? new Set()
    set.add(listener)
    listeners.current.set(sessionId, set)
    return () => {
      set.delete(listener)
      if (set.size === 0) listeners.current.delete(sessionId)
    }
  }, [])

  const onSessionLive = useCallback((sessionId: string, listener: (event: SessionLiveEvent) => void) => {
    const set = liveListeners.current.get(sessionId) ?? new Set()
    set.add(listener)
    liveListeners.current.set(sessionId, set)
    return () => {
      set.delete(listener)
      if (set.size === 0) liveListeners.current.delete(sessionId)
    }
  }, [])

  const unread = useMemo(() => new Set(sessions.filter((session) => {
    const reply = session.lastReply ?? previews[session.id]?.reply
    if (session.id === activeSessionId) return false
    const seen = Math.max(marks[session.id]?.at ?? 0, session.lastOpenedAt ?? 0)
    const readAt = seen || (marks._baseline?.at ?? Infinity)
    return marksReady && !!reply && reply.at > readAt
  }).map((session) => session.id)), [sessions, previews, marks, marksReady, activeSessionId])
  const value = useMemo<RemoteState>(
    () => ({ client, outbox, stream, sessions, projects, questions, runners, activeSessionId, info, unread, marksReady, markRead, previews, error, refresh, onSessionEvent, onSessionLive, latestStats, notices }),
    [client, outbox, stream, sessions, projects, questions, runners, activeSessionId, info, unread, marksReady, markRead, previews, error, refresh, onSessionEvent, onSessionLive, latestStats, notices]
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

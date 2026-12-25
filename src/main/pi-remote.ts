import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { WebSocket } from 'ws'
import type { UIMessage } from '../shared/ui-message'
import type { RemoteAnswer } from '../shared/remote-protocol'
import { PiRemoteDialog, type PiRemoteQuestion } from './pi-remote-dialog'

interface Config {
  port: number
  localToken: string
  sessionId: string
  allowPrompts: boolean
}

type Frame = Record<string, unknown>
function record(value: unknown): value is Frame { return !!value && typeof value === 'object' && !Array.isArray(value) }

export function piRemoteConfig(raw: unknown): Config | undefined {
  if (!record(raw) || raw.enabled !== true || raw.trustLocalRelay !== true) return
  const { port, localToken, sessionId, allowPrompts } = raw
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof localToken !== 'string' || !/^[!-~]{16,512}$/.test(localToken) ||
      typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(sessionId)) return
  return { port, localToken, sessionId, allowPrompts: allowPrompts === true }
}

export interface PiRemoteTarget {
  owner: object
  busy: boolean
  question?: PiRemoteQuestion
  messages(): Promise<UIMessage[]>
  answer(id: string, answer: RemoteAnswer): Promise<boolean>
  prompt(text: string, connected: () => boolean): Promise<boolean>
}

type Target = (id: string) => PiRemoteTarget | undefined
type Log = (message: string, level?: 'info' | 'error') => void

function project(messages: UIMessage[]) {
  const result = []
  let remaining = 96_000
  for (let i = messages.length - 1; i >= 0 && result.length < 40 && remaining > 0; i--) {
    const m = messages[i]
    if (!m.text || m.question || (m.role !== 'user' && m.role !== 'assistant')) continue
    const text = m.text.slice(0, Math.min(remaining, 24_000))
    remaining -= text.length
    result.push({ id: m.id, message: { role: m.role, timestamp: m.timestamp ?? 0,
      content: [{ type: 'text', text: text === m.text ? text : `${text}…` }] } })
  }
  return result.reverse()
}

// Only a locally started, explicitly trusted relay may receive this projection. Its viewer
// identity is not a paired Inkstone identity: never route it to the human approval API.
export class PiRemote {
  private readonly room: string
  private readonly instance = randomUUID()
  private socket?: WebSocket
  private timer?: NodeJS.Timeout
  private readonly handled = new Map<string, { hash: string; accepted: boolean }>()
  private stopped = false
  private connecting = false
  private delay = 1000

  constructor(private readonly config: Config, private readonly target: Target, private readonly log: Log) {
    this.room = `yan-${createHash('sha256').update(config.sessionId).digest('hex').slice(0, 32)}`
  }

  start(): void {
    if (this.stopped || this.connecting || this.socket) return
    this.connecting = true
    void this.connect().catch(() => this.retry()).finally(() => { this.connecting = false })
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
    this.socket?.terminate()
  }

  private retry(): void {
    if (this.stopped) return
    this.timer = setTimeout(() => this.start(), this.delay)
    this.delay = Math.min(this.delay * 2, 30_000)
  }

  private async connect(): Promise<void> {
    const { WebSocket } = await import('ws')
    if (this.stopped) return
    const { sessionId, localToken, port, allowPrompts } = this.config
    const first = this.target(sessionId)
    if (!first) { this.timer = setTimeout(() => this.start(), 2000); return }
    const owner = first.owner
    const room = this.room
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { maxPayload: 256 * 1024, handshakeTimeout: 5000, perMessageDeflate: false })
    this.socket = ws
    const connected = () => !this.stopped && ws === this.socket && ws.readyState === WebSocket.OPEN
    const current = () => {
      const view = connected() && this.target(sessionId)
      if (view && view.owner === owner) return view
      ws.terminate()
    }
    const send = (frame: Frame) => {
      if (!connected()) return
      if (ws.bufferedAmount > 1024 * 1024) { ws.terminate(); return }
      ws.send(JSON.stringify(frame))
    }
    const event = (event: Frame) => send({ type: 'event', room, event })
    let dialog: PiRemoteDialog | undefined
    let registered = false, authed = false, snapshot = true, busy = false, viewers = false, enabled = true
    let tail: string | undefined
    const refresh = async () => {
      const view = current()
      if (!view) return
      const messages = project(await view.messages())
      const live = current()
      if (!live) return
      const cursor = messages.findIndex(m => m.id === tail)
      if (snapshot || (tail && cursor < 0)) {
        send({ type: 'snapshot', room, messages: messages.map(m => m.message) })
        snapshot = false
      } else {
        for (const m of messages.slice(cursor + 1)) event({ type: 'message_end', message: m.message })
      }
      tail = messages.at(-1)?.id
      if (live.busy !== busy) {
        busy = live.busy
        event(busy ? { type: 'agent_start' } : { type: 'agent_end', messages: [] })
      }
      const q = live.question
      if (dialog && (!dialog.matches(q) || !viewers || !enabled)) {
        event({ type: 'dialog_close', dialogId: dialog.dialogId, outcome: 'gone' })
        dialog = undefined
      }
      if (!dialog && viewers && enabled && q && (!q.request.deadline || q.request.deadline > Date.now())) {
        dialog = new PiRemoteDialog(q)
        event(dialog.open())
      }
    }
    const handle = async (f: Frame) => {
      if (f.type === 'auth_result' && !authed) {
        if (f.ok !== true) { this.log('Pi-Remote: relay authentication failed', 'error'); this.stop(); return }
        authed = true
        send({ type: 'room_register', room: { id: room, label: 'Inkstone', cwd: 'Inkstone', epoch: 1, instance: this.instance } })
        return
      }
      if (!authed || f.room !== room) return
      if (f.type === 'room_registered' && !registered) {
        registered = true
        clearTimeout(deadline)
        this.delay = 1000
        this.log('Pi-Remote: connected')
        await refresh()
        return
      }
      if (f.type === 'dialog_gate') viewers = f.hasViewers === true
      if (f.type === 'dialog_answer_switch') enabled = f.enabled === true
      if (!registered) return
      if (f.type === 'resend_snapshot' || f.type === 'snapshot_request') snapshot = true
      if (f.type === 'dialog_answer' && typeof f.aid === 'string') {
        const { aid, dialogId } = f
        const reply = (ok: boolean, code?: string) => send({ type: 'dialog_answer_result', aid, dialogId, ok, code })
        const view = current()
        if (!view || !viewers || !enabled || !dialog || dialog.dialogId !== dialogId || !dialog.matches(view.question)) return reply(false, 'dialog_gone')
        const value = dialog.answer(f)
        if (!value) return reply(false, 'bad_args')
        if (value !== 'next' && !await view.answer(dialog.question.request.id, value)) return reply(false, 'dialog_gone')
        reply(true)
        event({ type: 'dialog_close', dialogId, outcome: f.action === 'deny' ? 'denied' : 'answered' })
        if (value === 'next') event(dialog.open())
        else dialog = undefined
      }
      if (f.type === 'command' && typeof f.id === 'string') {
        const result = (ok: boolean, code = 'unsupported') => send({ type: 'command_result', room, id: f.id, ok,
          ...(ok ? { data: { accepted: true } } : { code, error: 'Not available in Inkstone Pi-Remote' }) })
        if (!allowPrompts || f.command !== 'prompt' || !record(f.args)) return result(false)
        const { message, cid } = f.args
        if (typeof cid !== 'string' || !cid || cid.length > 200 || typeof message !== 'string' || !message.trim() || message.length > 16000 ||
            Object.keys(f.args).some(k => k !== 'message' && k !== 'cid')) return result(false, 'bad_args')
        const hash = createHash('sha256').update(message).digest('hex')
        const prior = this.handled.get(cid)
        if (prior) return result(prior.hash === hash && prior.accepted, 'bad_args')
        const view = current()
        if (!viewers || !view || view.busy || view.question) return result(false, 'busy')
        const attempt = { hash, accepted: false }
        this.handled.set(cid, attempt)
        if (this.handled.size > 512) this.handled.delete(this.handled.keys().next().value!)
        attempt.accepted = await view.prompt(message, connected)
        result(attempt.accepted)
        if (attempt.accepted) event({ type: 'remote_message', text: message, cid, at: Date.now() })
      }
    }
    let work = Promise.resolve(), queued = 0
    const enqueue = (job: () => Promise<void>) => {
      if (++queued > 64) { ws.terminate(); return }
      work = work.then(() => connected() ? job() : undefined).catch(() => ws.terminate()).finally(() => { queued-- })
    }
    const deadline = setTimeout(() => ws.terminate(), 12_000)
    const poll = setInterval(() => { if (registered && !queued) enqueue(refresh) }, 750)
    ws.on('open', () => send({ type: 'auth', role: 'local', proto: 4, token: localToken,
      caps: ['msg.cid', 'dialog.observe', 'dialog.respond', 'dialog.multiselect'] }))
    ws.on('message', data => enqueue(async () => {
      const frame: unknown = JSON.parse(data.toString())
      if (record(frame)) await handle(frame)
    }))
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      clearTimeout(deadline)
      clearInterval(poll)
      this.socket = undefined
      this.retry()
    })
  }
}

export function startPiRemote(target: Target, log: Log): (() => void) | undefined {
  const path = process.env.YAN_PI_REMOTE_CONFIG
  if (!path) return
  let client: PiRemote | undefined, stopped = false
  const invalid = () => log('Pi-Remote: invalid local configuration', 'error')
  if (!isAbsolute(path)) { invalid(); return }
  void readFile(path, 'utf8').then(text => {
    if (stopped) return
    const config = piRemoteConfig(JSON.parse(text.replace(/^\uFEFF/, '')))
    if (!config) { invalid(); return }
    client = new PiRemote(config, target, log)
    client.start()
  }).catch(invalid)
  return () => { stopped = true; client?.stop() }
}

import { randomUUID } from 'node:crypto'
import type { UIMessage } from '../shared/ipc'
import { pick } from '../shared/ui-lang'
import {
  buildSessionMessage,
  isSessionMessage,
  isUserSpeech,
  parseSessionMessage,
  SESSION_MESSAGE_DEDUPE_MS,
  SESSION_MESSAGE_QUEUE_MAX,
  SESSION_MESSAGE_TEXT_MAX,
  type SessionReplyStatus
} from '../shared/session-message'
import { pruneMailbox, type Letter, type MailboxState, type MailboxStore, type MailParty, type SenderWords } from './session-mailbox-store'

export const MAILBOX_POLL_MS = 3_000
const SETTLE_IDLE_MS = 2_000
const MISSING_MS = 10_000
const SEND_GAP_MS = 2_000
const REOPEN_MS = 60_000
const MAX_ATTEMPTS = 5
const PROTECT_MS = 2 * 60 * 60_000

export type MailSendResult = { ok: true } | { ok: false; uncertain?: boolean; error?: string }

export interface MailTarget {
  /** 正在运行、压缩、等用户答复，或在等自己派出的子代理 */
  busy(): boolean
  /** 正在等用户确认审批或回答提问 */
  waiting?(): boolean
  /** 额度用完等宿主暂停投递的情况 */
  held(): boolean
  messages(): Promise<readonly UIMessage[]>
  send(text: string): Promise<MailSendResult>
}

export interface MailboxDeps {
  find(sessionId: string): MailTarget | null
  /** 目标没有打开时在后台启动它，返回实际打开的会话 id；打不开返回 null，稍后再试 */
  open?(sessionId: string): Promise<string | null>
  /** 这些会话里已归档或删除的 */
  gone?(sessionIds: string[]): Promise<ReadonlySet<string>>
  store?: MailboxStore
  now?(): number
  monotonic?(): number
  /** 测试用：不启动自己的定时器 */
  manual?: boolean
}

export type PostStatus = 'started' | 'queued' | 'unconfirmed' | 'rejected' | 'full'

export interface PostResult {
  status: PostStatus
  id: string
  duplicate?: boolean
  /** 排队的原因是用户停掉了对方会话 */
  stopped?: boolean
  error?: string
}

export interface PostInput {
  from: MailParty
  to: MailParty
  text: string
  hop: number
  senderWords: string[]
}

export interface SessionMailbox {
  /** 不发送，只看这条会不会被去重或积压上限挡下 */
  check(input: Pick<PostInput, 'from' | 'to' | 'text'>): PostResult | null
  post(input: PostInput): Promise<PostResult>
  tick(): void
  settled(): Promise<void>
  markStopped(sessionId: string | undefined): void
  /** 这个会话手上还没结算的来信 */
  handling(sessionId: string): Letter | null
  /** 用户在会话里发言；发送失败时调用返回的函数恢复停止标记 */
  userSpoke(sessionId: string | undefined): () => void
  isStopped(sessionId: string): boolean
  /** 还在等回执或等投递的会话不该被空闲回收 */
  protects(sessionId: string | undefined): boolean
  senders(sessionId: string, ids: readonly string[]): SenderWords[]
  dispose(): void
}

interface Recent {
  from: string
  to: string
  text: string
  id: string
  at: number
  status: PostStatus
}

interface Outcome {
  status: SessionReplyStatus
  text: string
}

function replyText(text: string, sessionId: string): string {
  const points = [...text]
  if (points.length <= SESSION_MESSAGE_TEXT_MAX) return text
  return `${points.slice(0, SESSION_MESSAGE_TEXT_MAX).join('')}\n${pick(`（已截断，全文：yan session read --id ${sessionId}）`, `(Truncated. Full text: yan session read --id ${sessionId})`)}`
}

/** 对方处理完这条消息后的结论；没有找到这条消息时返回 null */
export function letterOutcome(messages: readonly UIMessage[], letterId: string): Outcome | null {
  let start = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user' && parseSessionMessage(messages[i].text)?.id === letterId) {
      start = i
      break
    }
  }
  if (start < 0) return null
  let last: UIMessage | undefined
  let text = ''
  let complete = false
  for (const message of messages.slice(start + 1)) {
    if (message.role === 'user') {
      if (message.agent || isSessionMessage(message.text)) break
      // 用户中途插话前对方已经答完的，那句才是给来源会话的结论，之后是用户自己的对话
      if (complete && isUserSpeech(message)) break
      continue
    }
    if (message.role !== 'assistant') continue
    last = message
    if (message.text.trim()) text = message.text.trim()
    complete = !!message.text.trim() && !message.toolCalls?.length && !message.error
  }
  const reason = last?.turnTiming?.terminalReason
  if (reason === 'stopped') return { status: 'stopped', text }
  if (reason === 'interrupted') return { status: 'interrupted', text }
  if (last?.error || reason === 'failed') return { status: 'error', text: [text, last?.error?.trim()].filter(Boolean).join('\n\n') }
  return { status: 'done', text }
}

export function createSessionMailbox(deps: MailboxDeps): SessionMailbox {
  const now = (): number => deps.now?.() ?? Date.now()
  // 落盘时间用系统时钟，进程内的等待和去重不随校时跳变。
  const monotonic = (): number => deps.monotonic?.() ?? performance.now()
  let restored = false
  let letters: Letter[] = []
  let words: SenderWords[] = []
  let recent: Recent[] = []
  const stopped = new Set<string>()
  const idleSince = new Map<string, number>()
  const waitingSince = new Map<string, number>()
  const sentAt = new Map<string, number>()
  const reopenedAt = new Map<string, number>()
  let goneCheckedAt = -Infinity
  let running: Promise<void> | null = null
  let again = false
  let disposed = false

  const persist = (): void => {
    if (!restored) return
    const state: MailboxState = pruneMailbox({ letters, stopped: [...stopped], words }, now())
    letters = letters.filter((letter) => state.letters.includes(letter))
    words = state.words
    deps.store?.save(state)
  }

  const drop = (letter: Letter): void => {
    letters = letters.filter((item) => item !== letter)
    idleSince.delete(letter.id)
    waitingSince.delete(letter.id)
  }

  const enqueueReply = (letter: Letter, status: SessionReplyStatus, text: string): void => {
    letters.push({
      id: `msg-${randomUUID()}`, kind: 'reply', from: letter.to, to: letter.from,
      text: replyText(text || pick('（没有文字回复）', '(No text reply)'), letter.to.sessionId), hop: letter.hop, re: letter.id, status, createdAt: now(), state: 'queued'
    })
  }

  const reply = (letter: Letter, status: SessionReplyStatus, text: string): void => {
    drop(letter)
    enqueueReply(letter, status, text)
    persist()
  }

  const recheck = (sessionId: string): string => pick(`要了解对方的情况：yan session read --id ${sessionId}`, `To check on the other session: yan session read --id ${sessionId}`)

  const restore = (): boolean => {
    if (restored) return true
    let loaded: MailboxState
    try {
      loaded = deps.store?.load(true) ?? { letters: [], stopped: [], words: [] }
    } catch {
      return false
    }
    const pendingStops = [...stopped]
    stopped.clear()
    for (const id of loaded.stopped) stopped.add(id)
    words = loaded.words
    // 启动时不自动唤醒；等所有来信和读错期间的停收标记合并完再落盘。
    for (const letter of loaded.letters) {
      if (letter.state === 'queued') letters.push(letter)
      else if (letter.kind === 'message') {
        const status = letter.state === 'delivered' ? 'interrupted' : 'unconfirmed'
        enqueueReply(letter, status, recheck(letter.to.sessionId))
      }
    }
    for (const letter of letters) stopped.add(letter.to.sessionId)
    for (const id of pendingStops) stopped.add(id)
    restored = true
    if (loaded.letters.length || pendingStops.length) persist()
    return true
  }
  restore()

  const occupied = (sessionId: string, except?: Letter): boolean =>
    letters.some((letter) => letter !== except && letter.to.sessionId === sessionId && letter.state !== 'queued')

  const ready = (letter: Letter): MailTarget | null => {
    const { sessionId } = letter.to
    if (letter.state !== 'queued' || stopped.has(sessionId) || occupied(sessionId, letter)) return null
    if (monotonic() - (sentAt.get(sessionId) ?? -Infinity) < SEND_GAP_MS) return null
    // 同一会话按先来后到
    if (letters.find((item) => item.to.sessionId === sessionId && item.state === 'queued') !== letter) return null
    const target = deps.find(sessionId)
    return target && !target.busy() && !target.held() ? target : null
  }

  const arrived = async (target: MailTarget, id: string): Promise<boolean> => {
    const messages = await target.messages().catch(() => [])
    return messages.some((message) => message.role === 'user' && parseSessionMessage(message.text)?.id === id)
  }

  const deliver = async (letter: Letter, target: MailTarget): Promise<MailSendResult> => {
    // 先落盘「正在发」：发出后进程退出，下次启动不会再投一遍
    letter.state = 'sending'
    sentAt.set(letter.to.sessionId, monotonic())
    persist()
    let result: MailSendResult
    try {
      const userWords = words.find((item) => item.id === letter.id)?.words
      result = await target.send(buildSessionMessage({
        id: letter.id, kind: letter.kind, sessionId: letter.from.sessionId, title: letter.from.title, hop: letter.hop,
        ...(letter.re ? { re: letter.re } : {}), ...(letter.status ? { status: letter.status } : {}), body: letter.text,
        ...(userWords ? { userWords } : {})
      }))
    } catch (error) {
      result = { ok: false, uncertain: true, error: error instanceof Error ? error.message : String(error) }
    }
    sentAt.set(letter.to.sessionId, monotonic())
    if (!result.ok && result.uncertain && await arrived(target, letter.id)) result = { ok: true }
    if (result.ok || result.uncertain) {
      if (letter.kind === 'reply') drop(letter)
      else letter.state = 'delivered'
    } else letter.state = 'queued'
    persist()
    return result
  }

  const settle = async (letter: Letter): Promise<void> => {
    const target = deps.find(letter.to.sessionId)
    if (target?.busy()) {
      idleSince.delete(letter.id)
      if (target.waiting?.()) {
        if (!letter.waitingNotified) {
          const since = waitingSince.get(letter.id) ?? monotonic()
          waitingSince.set(letter.id, since)
          if (monotonic() - since >= SETTLE_IDLE_MS) {
            letter.waitingNotified = true
            enqueueReply(
              letter,
              'waiting',
              pick('对方会话正在等待用户确认或回答问题；处理完后仍会自动送回最终回复。', 'The other session is waiting for user approval or input. Its final reply will still return automatically once done.')
            )
            persist()
          }
        }
      } else {
        waitingSince.delete(letter.id)
      }
      return
    }
    waitingSince.delete(letter.id)
    const since = idleSince.get(letter.id) ?? monotonic()
    idleSince.set(letter.id, since)
    const waited = monotonic() - since
    if (waited < SETTLE_IDLE_MS) return
    if (!target) {
      if (waited >= MISSING_MS) reply(letter, 'interrupted', recheck(letter.to.sessionId))
      return
    }
    const messages = await target.messages().catch(() => null)
    if (!messages || !letters.includes(letter) || deps.find(letter.to.sessionId)?.busy()) return
    const outcome = letterOutcome(messages, letter.id)
    if (outcome?.status === 'done' && !outcome.text && stopped.has(letter.to.sessionId)) outcome.status = 'stopped'
    if (outcome && (outcome.text || outcome.status !== 'done' || waited >= MISSING_MS)) {
      reply(letter, outcome.status, outcome.text)
      return
    }
    if (outcome || waited < MISSING_MS) return
    if (letter.told) {
      drop(letter)
      persist()
    } else reply(letter, 'unconfirmed', recheck(letter.to.sessionId))
  }

  const dropGone = async (): Promise<void> => {
    if (!deps.gone || monotonic() - goneCheckedAt < REOPEN_MS) return
    const waiting = [...new Set(letters.filter((letter) => letter.state === 'queued').map((letter) => letter.to.sessionId))]
    if (!waiting.length) return
    goneCheckedAt = monotonic()
    const gone = await deps.gone(waiting).catch(() => new Set<string>())
    for (const letter of [...letters]) {
      if (letter.state !== 'queued' || !gone.has(letter.to.sessionId)) continue
      if (letter.kind === 'message') reply(letter, 'unconfirmed', pick('对方会话已归档或删除，消息没有送出。', 'The other session was archived or deleted; the message was not sent.'))
      else drop(letter)
      persist()
    }
  }

  const reopen = async (letter: Letter): Promise<void> => {
    const { sessionId } = letter.to
    if (!deps.open || letter.state !== 'queued' || stopped.has(sessionId) || deps.find(sessionId)) return
    if (monotonic() - (reopenedAt.get(sessionId) ?? -Infinity) < REOPEN_MS) return
    reopenedAt.set(sessionId, monotonic())
    const opened = await deps.open(sessionId).catch(() => null)
    // 会话链续到新文件后 id 会变，等待中的信跟着改收件人
    if (opened && opened !== sessionId && letter.state === 'queued') {
      letter.to = { ...letter.to, sessionId: opened }
      words = words.map((item) => item.id === letter.id ? { ...item, to: opened } : item)
      persist()
    }
  }

  const round = async (): Promise<void> => {
    await dropGone()
    for (const letter of [...letters]) {
      if (disposed) return
      if (!letters.includes(letter)) continue
      if (letter.state === 'delivered') await settle(letter)
    }
    for (const letter of [...letters]) {
      if (disposed) return
      if (!letters.includes(letter)) continue
      await reopen(letter)
      const target = ready(letter)
      if (!target) continue
      const result = await deliver(letter, target)
      if (result.ok || result.uncertain) continue
      letter.attempts = (letter.attempts ?? 0) + 1
      if (letter.attempts < MAX_ATTEMPTS) persist()
      else if (letter.kind === 'message') reply(letter, 'unconfirmed', pick(`对方会话没有接收：${result.error ?? '未知原因'}`, `The other session did not accept it: ${result.error ?? 'unknown reason'}`))
      else {
        console.warn(`[session-mailbox] 回执连续投递失败，放弃：${letter.id}`)
        drop(letter)
        persist()
      }
    }
  }

  const tick = (): void => {
    if (disposed || !letters.length) return
    if (running) {
      again = true
      return
    }
    running = round().catch((error) => console.warn('[session-mailbox] 投递出错', error)).finally(() => {
      running = null
      if (!again) return
      again = false
      tick()
    })
  }

  const timer = deps.manual ? null : setInterval(tick, MAILBOX_POLL_MS)
  timer?.unref?.()

  const statusOf = (id: string, fallback: PostStatus): PostStatus => {
    const letter = letters.find((item) => item.id === id)
    if (!letter) return fallback
    if (letter.told) return 'unconfirmed'
    return letter.state === 'queued' ? 'queued' : 'started'
  }

  const check: SessionMailbox['check'] = ({ from, to, text }) => {
    if (!restore()) return { status: 'rejected', id: '' }
    recent = recent.filter((item) => monotonic() - item.at < SESSION_MESSAGE_DEDUPE_MS)
    const known = recent.find((item) => item.from === from.sessionId && item.to === to.sessionId && item.text === text)
    if (known) return { status: statusOf(known.id, known.status), id: known.id, duplicate: true }
    const waiting = letters.filter((letter) => letter.to.sessionId === to.sessionId && letter.kind === 'message' && letter.state === 'queued')
    return waiting.length >= SESSION_MESSAGE_QUEUE_MAX ? { status: 'full', id: '' } : null
  }

  return {
    check,
    async post(input) {
      const blocked = check(input)
      if (blocked) return blocked
      const at = now()
      const id = `msg-${randomUUID()}`
      const letter: Letter = { id, kind: 'message', from: input.from, to: input.to, text: input.text, hop: input.hop, createdAt: at, state: 'queued' }
      const entry: Recent = { from: input.from.sessionId, to: input.to.sessionId, text: input.text, id, at: monotonic(), status: 'queued' }
      letters.push(letter)
      recent.push(entry)
      if (input.senderWords.length) words.push({ id, to: input.to.sessionId, title: input.from.title, words: input.senderWords, at })
      persist()
      const target = ready(letter)
      if (!target) return { status: 'queued', id, ...(stopped.has(input.to.sessionId) ? { stopped: true } : {}) }
      const result = await deliver(letter, target)
      if (result.ok) {
        entry.status = 'started'
        return { status: 'started', id }
      }
      if (result.uncertain) {
        letter.told = true
        entry.status = 'unconfirmed'
        persist()
        return { status: 'unconfirmed', id, ...(result.error ? { error: result.error } : {}) }
      }
      drop(letter)
      recent = recent.filter((item) => item !== entry)
      words = words.filter((item) => item.id !== id)
      persist()
      return { status: 'rejected', id, ...(result.error ? { error: result.error } : {}) }
    },
    tick,
    async settled() {
      while (running) await running
    },
    markStopped(sessionId) {
      restore()
      if (!sessionId || stopped.has(sessionId)) return
      stopped.add(sessionId)
      persist()
    },
    handling: (sessionId) => letters.find((letter) => letter.to.sessionId === sessionId && letter.kind === 'message' && letter.state !== 'queued') ?? null,
    userSpoke(sessionId) {
      if (!sessionId || !restore()) return () => undefined
      // 让用户自己的消息先开始，排队的来信等它结束
      sentAt.set(sessionId, monotonic())
      if (!stopped.delete(sessionId)) return () => undefined
      persist()
      return () => {
        stopped.add(sessionId)
        persist()
      }
    },
    isStopped: (sessionId) => !restore() || stopped.has(sessionId),
    protects(sessionId) {
      if (!sessionId || stopped.has(sessionId)) return false
      return letters.some((letter) => now() - letter.createdAt < PROTECT_MS &&
        (letter.to.sessionId === sessionId || (letter.kind === 'message' && letter.from.sessionId === sessionId)))
    },
    senders(sessionId, ids) {
      const wanted = new Set(ids)
      const queued = new Set(letters.filter((letter) => letter.state === 'queued').map((letter) => letter.id))
      return words.filter((item) => item.to === sessionId && wanted.has(item.id) && !queued.has(item.id))
    },
    dispose() {
      disposed = true
      if (timer) clearInterval(timer)
    }
  }
}

import { CapabilityCommandError } from './capability-server'
import type { SessionListEntry, SessionMessageOrigin, SessionMessenger } from './agent-commands/session-message'
import type { AgentController } from './agent'
import type { ApprovalAskInput } from './approval-broker'
import { createSessionMailbox, type MailSendResult, type MailTarget, type SessionMailbox } from './session-mailbox'
import type { MailboxStore } from './session-mailbox-store'
import { normalizePermissionMode, type ApprovalAnswer, type PermissionMode, type SessionGrantInfo } from '../shared/approval'
import type { RunnerStatus, SessionQuoteResult, SessionSummary, UIMessage } from '../shared/ipc'
import { isUserSpeech, senderUserWords, sessionMessageTitle, sessionMessageTrigger, SESSION_MESSAGE_HOPS_MAX } from '../shared/session-message'
import { pick } from '../shared/ui-lang'

type LiveAgent = Pick<AgentController, 'running' | 'getState' | 'getMessages' | 'send' | 'holdsNotices' | 'hasLocalModelActivity' | 'hasRunningBash' | 'sshAllowed'>

export interface LiveSessions {
  statuses(): RunnerStatus[]
  agentOf(runId: string): LiveAgent | null | undefined
}

export interface SessionMessagesDeps {
  live(): LiveSessions | null
  /** 有标题的会话列表，含归档；同一条会话链只留代表段 */
  sessions(): Promise<SessionSummary[]>
  resolve(sessionId: string): Promise<{ ok: true; summary: SessionSummary } | { ok: false; error: string }>
  /** 在后台打开会话，不切换界面 */
  open(sessionId: string): Promise<{ ok: true; sessionId: string } | { ok: false; error: string }>
  snapshot(path: string, title: string): Promise<SessionQuoteResult>
  ask(input: ApprovalAskInput): Promise<ApprovalAnswer | null>
  permissionMode(): Promise<PermissionMode | undefined>
  /** Antigravity 会话自己的审批档；别的会话返回 undefined */
  antigravityMode(sessionId: string): string | undefined
  grants(sessionId: string): SessionGrantInfo[]
  runningSubagents(sessionId: string): boolean
  projectName(projectId: string): Promise<string | undefined>
  cwdKey(cwd: string): string
  store?: MailboxStore
  now?(): number
  manual?: boolean
}

export interface SessionMessages extends SessionMessenger {
  mailbox: SessionMailbox
}

const LAST_REPLY_MAX = 1_000

const MODE_REACH: Record<PermissionMode, number> = { danger: 1, all: 2, open: 3 }
const ANTIGRAVITY_REACH: Record<string, number> = { plan: 0, default: 0, 'accept-edits': 1, auto: 2 }

/** 对方有哪些来源会话没有的放行；给批准卡和「是否必须再问」用 */
export function widerThan(
  source: { mode: PermissionMode; antigravity?: string; grants: SessionGrantInfo[]; ssh: string[] },
  target: { mode: PermissionMode; antigravity?: string; grants: SessionGrantInfo[]; ssh: string[] }
): boolean {
  const reach = (side: typeof source): number => side.antigravity === undefined ? MODE_REACH[side.mode] : ANTIGRAVITY_REACH[side.antigravity] ?? 3
  if (reach(target) > reach(source)) return true
  const keys = (side: typeof source): Set<string> => new Set([
    // 能给别的会话发消息不算权限更宽：被消息触发的那一轮本来就不能转发
    ...side.grants.filter((grant) => grant.tool !== 'session').map((grant) => `${grant.tool}\u0000${grant.what}`),
    ...side.ssh.map((alias) => `ssh\u0000${alias}`)
  ])
  const own = keys(source)
  return [...keys(target)].some((key) => !own.has(key))
}

function fail(code: string, message: string): never {
  throw new CapabilityCommandError(code, message)
}

export function createSessionMessages(deps: SessionMessagesDeps): SessionMessages {
  const sameCwd = (a: string, b: string): boolean => deps.cwdKey(a) === deps.cwdKey(b)
  const statusOf = (sessionId: string): RunnerStatus | undefined => deps.live()?.statuses().find((status) => status.sessionId === sessionId)
  const agentOf = (sessionId: string): LiveAgent | null => {
    const status = statusOf(sessionId)
    return (status && deps.live()?.agentOf(status.runId)) || null
  }
  const stateOf = (sessionId: string): SessionListEntry['state'] => {
    const status = statusOf(sessionId)
    if (!status) return 'closed'
    return status.waiting ? 'waiting' : status.running ? 'running' : 'idle'
  }

  const targetOf = (sessionId: string): MailTarget | null => {
    const live = deps.live()
    const status = statusOf(sessionId)
    const agent = status && live?.agentOf(status.runId)
    if (!live || !status || !agent?.running || !agent.getState()) return null
    return {
      busy: () => {
        const state = agent.getState()
        return !state || !!state.isAgentRunning || !!state.isStreaming || !!state.isCompacting || !!state.pendingMessageCount ||
          agent.hasLocalModelActivity() || agent.hasRunningBash() || deps.runningSubagents(sessionId)
      },
      waiting: () => Boolean(statusOf(sessionId)?.waiting),
      held: () => agent.holdsNotices(),
      messages: () => agent.getMessages({ includeStreaming: true }),
      send: async (text): Promise<MailSendResult> => {
        const result = await agent.send(text, undefined, 'followUp', undefined, status.generation)
        if (result.ok) return { ok: true }
        const now = deps.live()?.statuses().find((item) => item.runId === status.runId)
        const moved = deps.live() !== live || now?.generation !== status.generation || now?.sessionId !== sessionId
        return { ok: false, uncertain: moved, ...(result.error ? { error: result.error } : {}) }
      }
    }
  }

  const mailbox = createSessionMailbox({
    find: targetOf,
    open: async (sessionId) => {
      const resolved = await deps.resolve(sessionId)
      if (!resolved.ok || resolved.summary.archivedAt) return null
      const opened = await deps.open(sessionId)
      return opened.ok ? opened.sessionId : null
    },
    gone: async (ids) => {
      const list = new Map((await deps.sessions()).map((item) => [item.id, item]))
      return new Set(ids.filter((id) => !statusOf(id) && (!list.has(id) || !!list.get(id)?.archivedAt)))
    },
    ...(deps.store ? { store: deps.store } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.manual ? { manual: true } : {})
  })

  const resolveTarget = async (id: string): Promise<SessionSummary> => {
    const resolved = await deps.resolve(id)
    if (!resolved.ok) fail('session_not_found', resolved.error)
    return resolved.summary
  }

  const titleOf = (summary: Pick<SessionSummary, 'title'>): string => sessionMessageTitle(summary.title) || pick('未命名会话', 'Untitled session')

  /** 本轮由别的会话的消息触发时，只允许接着和回执的来源说话 */
  const hopFor = async (origin: SessionMessageOrigin, messages: readonly UIMessage[], targetId: string): Promise<number> => {
    const trigger = sessionMessageTrigger(messages)
    if (!trigger) {
      // 压缩后可能看不到触发本轮的那条消息，再问一次信箱
      if (!messages.some(isUserSpeech) && mailbox.handling(origin.sessionId)) fail('session_send_not_user_turn', relayMessage())
      return 1
    }
    if (trigger.kind === 'message') fail('session_send_not_user_turn', relayMessage())
    const source = await deps.resolve(trigger.sessionId)
    const sourceId = source.ok ? source.summary.id : trigger.sessionId
    if (sourceId !== targetId) {
      fail('session_send_not_user_turn', pick('这一轮由另一个会话的回执触发，只能继续联系那个会话；要发给别的会话，等本会话的用户发言后再发。', 'This turn was started by another session\'s reply, so only that session can be contacted. To message others, wait until this session\'s user speaks.'))
    }
    if (trigger.hop >= SESSION_MESSAGE_HOPS_MAX) {
      fail('session_send_too_many_rounds', pick(`两个会话已连续往返 ${SESSION_MESSAGE_HOPS_MAX} 次，先把情况告诉本会话的用户。`, `The two sessions already went back and forth ${SESSION_MESSAGE_HOPS_MAX} times. Report to this session's user first.`))
    }
    return trigger.hop + 1
  }

  const relayMessage = (): string => pick('这一轮由另一个会话的消息触发，最后一条回复会自动送回对方，不能再发消息给任何会话。等本会话的用户发言后才能发。', 'This turn was started by another session\'s message. Your final reply returns to it automatically, and no session can be messaged until this session\'s user speaks.')

  return {
    mailbox,

    async list(origin, { all, query, limit }) {
      const sessions = (await deps.sessions()).filter((item) => !item.archivedAt)
      const own = sessions.find((item) => item.id === origin.sessionId)
      const ownProject = own?.projectId ?? statusOf(origin.sessionId)?.projectId
      const words = query.toLowerCase().split(/\s+/).filter(Boolean)
      const names = new Map<string, string | undefined>()
      const nameOf = async (projectId: string): Promise<string | undefined> => {
        if (!names.has(projectId)) names.set(projectId, await deps.projectName(projectId))
        return names.get(projectId)
      }
      const matched: SessionSummary[] = []
      for (const item of sessions) {
        if (!all && (ownProject ? item.projectId !== ownProject : !sameCwd(item.cwd, origin.cwd))) continue
        const haystack = `${item.title}\n${item.projectId ? await nameOf(item.projectId) ?? '' : ''}\n${item.cwd}`.toLowerCase()
        if (words.every((word) => haystack.includes(word))) matched.push(item)
      }
      matched.sort((a, b) => (b.lastActivityAt ?? b.updatedAt) - (a.lastActivityAt ?? a.updatedAt))
      const entries = await Promise.all(matched.slice(0, limit).map(async (item): Promise<SessionListEntry> => {
        const project = item.projectId ? await nameOf(item.projectId) : undefined
        return {
          id: item.id, title: titleOf(item), ...(project ? { project } : {}), cwd: item.cwd,
          updatedAt: new Date(item.lastActivityAt ?? item.updatedAt).toISOString(), state: stateOf(item.id),
          ...(item.id === origin.sessionId ? { current: true as const } : {})
        }
      }))
      return { sessions: entries, more: Math.max(0, matched.length - entries.length) }
    },

    async read(_origin, id) {
      const summary = await resolveTarget(id)
      const saved = summary.path ? await deps.snapshot(summary.path, titleOf(summary)) : null
      if (!saved?.ok) fail('session_read_failed', pick('这个会话还没有保存，或会话文件读不出来', 'This session is not saved yet, or its file could not be read'))
      const reply = summary.lastReply?.text.trim()
      return {
        id: summary.id, title: titleOf(summary), state: stateOf(summary.id), path: saved.path, messages: saved.messages,
        ...(reply ? { lastReply: [...reply].slice(0, LAST_REPLY_MAX).join('') } : {})
      }
    },

    async send(origin, id, text) {
      const source = agentOf(origin.sessionId)
      const sourceRun = statusOf(origin.sessionId)
      if (!source || !sourceRun) fail('session_source_changed', pick('来源会话已变化，消息没有发出', 'The source session changed; nothing was sent'))
      const summary = await resolveTarget(id)
      const to = { sessionId: summary.id, title: titleOf(summary) }
      if (to.sessionId === origin.sessionId) fail('session_send_self', pick('不能给自己发消息', 'A session cannot message itself'))
      if (summary.archivedAt) fail('session_archived', pick('对方会话已归档，不能发消息', 'That session is archived and cannot be messaged'))
      const messages = await source.getMessages({ includeStreaming: true })
      const hop = await hopFor(origin, messages, to.sessionId)
      const ownSummary = await deps.resolve(origin.sessionId)
      const from = { sessionId: origin.sessionId, title: ownSummary.ok ? titleOf(ownSummary.summary) : pick('未命名会话', 'Untitled session') }
      const queueFull = (): never => fail('session_queue_full', pick('对方会话积压的消息太多，这条没有发出；等它处理完再发。', 'That session has too many queued messages; nothing was sent. Try again after it catches up.'))
      const answerTo = { id: to.sessionId, title: to.title }
      const known = mailbox.check({ from, to, text })
      if (known?.status === 'full') queueFull()
      if (known && known.status !== 'rejected' && known.status !== 'full') return { status: known.status, to: answerTo, messageId: known.id, duplicate: true }

      const mode = normalizePermissionMode(await deps.permissionMode())
      const side = (sessionId: string): Parameters<typeof widerThan>[0] => {
        const antigravity = deps.antigravityMode(sessionId)
        return { mode, ...(antigravity === undefined ? {} : { antigravity }), grants: deps.grants(sessionId), ssh: agentOf(sessionId)?.sshAllowed() ?? [] }
      }
      const wider = widerThan(side(origin.sessionId), side(to.sessionId))
      const project = summary.projectId ? await deps.projectName(summary.projectId) : undefined
      const senderWords = senderUserWords(messages)
      const reasons = [
        ...(project ? [pick(`项目：${project}`, `Project: ${project}`)] : []),
        ...(sameCwd(summary.cwd, origin.cwd) ? [pick('两个会话在同一个文件夹，可能同时改文件', 'Both sessions use the same folder and may edit files at the same time')] : []),
        ...(wider ? [pick('对方会话的权限比这里宽', 'That session has broader permissions than this one')] : []),
        ...(mailbox.isStopped(to.sessionId) ? [pick('你停止过对方会话，消息会等你回去发言后再处理', 'You stopped that session; the message waits until you speak there')] : []),
        ...(senderWords.length ? [pick(`附上你在这里最近的 ${senderWords.length} 句原话`, `Includes your last ${senderWords.length} message(s) here`)] : [])
      ]
      await origin.beforeAsking()
      const choice = await deps.ask({
        runId: sourceRun.runId, sessionId: origin.sessionId, owner: origin.owner,
        kind: 'message', tool: 'session',
        title: pick(`Agent 想给会话「${to.title}」发消息`, `Agent wants to message session "${to.title}"`),
        detail: text, reasons, cwd: summary.cwd, canRemember: false,
        ...(wider ? { sessionGrant: false as const } : {})
      })
      if (!choice || choice.choice === 'deny') {
        return { status: choice ? 'denied' : 'no-answer', to: answerTo, ...(choice?.feedback ? { feedback: choice.feedback } : {}) }
      }
      const after = statusOf(origin.sessionId)
      if (after?.runId !== sourceRun.runId || after.generation !== sourceRun.generation) fail('session_source_changed', pick('批准期间来源会话已变化，消息没有发出', 'The source session changed while waiting for approval; nothing was sent'))
      if (!mailbox.isStopped(to.sessionId) && !targetOf(to.sessionId)) {
        const opened = await deps.open(to.sessionId)
        if (!opened.ok) fail('session_open_failed', pick(`对方会话没能在后台打开，消息没有发出：${opened.error}`, `That session could not be opened in the background; nothing was sent: ${opened.error}`))
        to.sessionId = answerTo.id = opened.sessionId
      }
      const posted = await mailbox.post({ from, to, text, hop, senderWords })
      if (posted.status === 'full') queueFull()
      if (posted.status === 'rejected' || posted.status === 'full') fail('session_send_rejected', pick(`对方会话没有接收，消息没有发出：${posted.error ?? '未知原因'}`, `That session did not accept the message; nothing was sent: ${posted.error ?? 'unknown reason'}`))
      return {
        status: posted.status, to: answerTo, messageId: posted.id,
        ...(posted.duplicate ? { duplicate: true } : {}), ...(posted.stopped ? { stopped: true } : {})
      }
    },

    senders: (sessionId, ids) => mailbox.senders(sessionId, ids).map(({ title, words }) => ({ title, words }))
  }
}

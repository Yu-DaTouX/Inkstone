// 命令行等待模式：能在后台跑命令的 Agent 派活后起它，会话做完或要人时进程退出，
// 客户端把「后台命令结束了」交还给 Agent。等待期间不经过任何模型。

import { realpathSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { delay } from '../../shared/delay'
import { pick } from '../../shared/ui-lang'
import { InkstoneError, type InkstoneClient } from './connection'
import { betweenTurns, clip, endedAs, runState, type History, type Runner, type Snapshot } from './tools'
import type { RemotePendingQuestion } from '../../shared/remote-protocol'

const REPLY_CHARS = 300
const MAX_TARGETS = 20
const TARGET_RE = /^([A-Za-z0-9][\w.:-]{0,199})(?:@(\d{1,15}))?$/

/** since 是派活时电脑端自己的时钟：只有比它新的回复才算这次派活的结果 */
export interface WaitTarget { id: string; since?: number }
export interface WaitOptions { all?: boolean; maxMs: number }
export interface WaitTiming { pollMs?: number; confirmMs?: number; startMs?: number; offlineMs?: number }

interface Watch extends WaitTarget { title?: string; seenBusy: boolean; quiet: number; staleAt?: number; result?: { state: string; urgent?: boolean; [key: string]: unknown } }

export function waitToken(target: WaitTarget): string | undefined {
  const token = target.since === undefined ? target.id : `${target.id}@${target.since}`
  return TARGET_RE.test(token) ? token : undefined
}

export function parseWaitArgs(args: string[]): { targets: WaitTarget[]; options: WaitOptions } {
  const targets = new Map<string, WaitTarget>()
  let all = false
  let minutes = 240
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--all') all = true
    else if (arg === '--minutes') {
      minutes = Number(args[++i])
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new InkstoneError(pick('--minutes 后面写 1 到 1440 的整数', '--minutes takes a whole number from 1 to 1440'), 'bad_arguments')
    } else {
      const match = TARGET_RE.exec(arg)
      if (!match) throw new InkstoneError(pick(`看不懂「${arg}」。用法：wait <会话 id>… [--all] [--minutes 240]`, `Cannot read "${arg}". Usage: wait <session id>... [--all] [--minutes 240]`), 'bad_arguments')
      targets.set(match[1], { id: match[1], ...(match[2] ? { since: Number(match[2]) } : {}) })
    }
  }
  if (!targets.size || targets.size > MAX_TARGETS) throw new InkstoneError(pick(`写上要等的会话 id，一次 1 到 ${MAX_TARGETS} 个`, `Give 1 to ${MAX_TARGETS} session ids to wait for`), 'bad_arguments')
  return { targets: [...targets.values()], options: { all, maxMs: minutes * 60_000 } }
}

// 断线、超时和宿主一时忙不过来都接着等；配对失效等不回来
function temporary(error: unknown): boolean {
  return error instanceof InkstoneError && (error.code === 'offline' || error.code === 'timed_out' || error.status === 429 || error.status >= 500)
}

export async function waitForSessions(client: InkstoneClient, targets: WaitTarget[], options: WaitOptions, timing: WaitTiming = {}): Promise<{ code: number; reason: string; report: object; running: WaitTarget[] }> {
  const { pollMs = 3000, confirmMs = 1000, startMs = 60_000, offlineMs = 120_000 } = timing
  const watches: Watch[] = targets.map((target) => ({ ...target, seenBusy: false, quiet: 0 }))
  const deadline = Date.now() + options.maxMs

  const look = async (watch: Watch, snap: Snapshot, questions: RemotePendingQuestion[]): Promise<void> => {
    watch.title = snap.sessions?.find((session) => session.id === watch.id)?.title || watch.title
    const runner: Runner | undefined = snap.agent?.runners?.find((item) => item.sessionId === watch.id)
    const state = runState(runner, questions)
    if (state === 'asking' || state === 'needs_user') {
      watch.result = { state, urgent: true, questions: questions.map((question) => ({ question_id: question.id, title: clip(question.title || (question.sensitive ? '' : question.message), REPLY_CHARS), ...(question.sensitive ? { needs_user: true } : {}) })) }
      return
    }
    if (state !== 'idle' && state !== 'failed') {
      watch.seenBusy = true
      watch.quiet = 0
      watch.staleAt = undefined
      return
    }
    let history: History
    try {
      history = await client.call<History>('session.history', { sessionId: watch.id, limit: 10 })
    } catch (error) {
      if (!(error instanceof InkstoneError) || error.status !== 404) throw error
      watch.result = { state: 'not_found', error: error.message }
      return
    }
    watch.title = history.session?.title || watch.title
    const messages = history.messages.filter((message) => !message.hostNotice)
    const last = messages.at(-1)
    const ended = state === 'failed' ? state : endedAs(messages)
    const held = betweenTurns(history, ended)
    const fresh = !held && (watch.seenBusy || watch.since === undefined || state === 'failed' || (last?.role === 'assistant' && (last.timestamp ?? 0) >= watch.since))
    if (!fresh) {
      watch.quiet = 0
      watch.staleAt ??= Date.now()
      if (Date.now() - watch.staleAt >= startMs) watch.result = { state: 'not_started', note: held
        ? pick('还有排队的消息，但会话一直没有接着跑', 'Messages are still queued, but the session is not picking them up')
        : pick('发出后一直没看到它开始，也没有新回复', 'It never started after the send, and there is no new reply') }
      return
    }
    // 一轮刚结束、排队的下一条刚取走时会有一瞬间两头都看不到，隔一下再看一次才算数
    if (++watch.quiet < 2) return
    const reply = messages.findLast((message) => message.role === 'assistant')
    watch.result = {
      state: ended,
      ...(last?.error ? { error: clip(last.error, REPLY_CHARS) } : {}),
      ...(reply?.text ? { last_reply: clip(reply.text.replace(/\s+/g, ' ').trim(), REPLY_CHARS) } : {})
    }
  }

  const finish = (code: number, reason: string, extra: object = {}) => {
    const settled = watches.filter((watch) => watch.result)
    const running = watches.filter((watch) => !watch.result)
    const report = {
      reason, ...extra,
      sessions: settled.map(({ id, title, result }) => { const { urgent: _urgent, ...rest } = result!; return { session_id: id, title, ...rest } }),
      ...(running.length ? { [reason === 'finished' || reason === 'needs_someone' || reason === 'time_limit' ? 'still_running' : 'unknown']: running.map(({ id, title }) => ({ session_id: id, title })) } : {})
    }
    return { code, reason, report, running: running.map(({ id, since }) => ({ id, ...(since === undefined ? {} : { since }) })) }
  }

  let introduced = false
  let failures = 0
  let failedAt = 0
  for (;;) {
    try {
      // 和 MCP 服务一样先说明自己是程序，砚据此限制它
      if (!introduced) await client.call('info', { agent: true })
      introduced = true
      const [snap, asked] = await Promise.all([client.call<Snapshot>('status', {}), client.call<{ questions?: RemotePendingQuestion[] }>('questions', {})])
      await Promise.all(watches.filter((watch) => !watch.result).map((watch) => look(watch, snap, (asked.questions ?? []).filter((question) => question.sessionId === watch.id))))
      failures = 0
    } catch (error) {
      if (!temporary(error)) throw error
      if (!failures++) failedAt = Date.now()
      // 电脑睡眠会让时间一下跳过去，所以还要真的试过几次
      if (failures >= 5 && Date.now() - failedAt >= offlineMs) {
        return finish(1, 'offline', { error: (error as Error).message, note: pick('一直连不上砚：它可能退出了，或关了手机与远程接入。会话的情况不明。', 'Inkstone stayed unreachable: it may have quit, or remote access is off. What happened to the sessions is unknown.') })
      }
    }
    const settled = watches.filter((watch) => watch.result)
    if (settled.some((watch) => watch.result!.urgent)) return finish(0, 'needs_someone')
    if (settled.length && (!options.all || settled.length === watches.length)) return finish(0, 'finished')
    if (Date.now() >= deadline) return finish(2, 'time_limit', { note: pick('到了最长等待时间，会话还没结束', 'Reached the longest wait; not finished yet') })
    await delay(watches.some((watch) => !watch.result && watch.quiet) ? confirmMs : pollMs)
  }
}

export interface WaitProgram { execPath: string; script: string; platform: NodeJS.Platform; path?: string; electron?: boolean; args?: string[] }

/** 双引号在 bash、PowerShell 和 cmd 里都认；路径里有 $ 或反引号时会被展开，只能改用单引号 */
function quote(value: string): string {
  return /^[\w./:@=-]+$/.test(value) ? value : /[$`]/.test(value) ? `'${value}'` : `"${value}"`
}

/** 可以照抄的等待命令。三种壳都能跑：路径用正斜杠，能写 node 就不写它的完整路径 */
export function waitCommand(program: WaitProgram, targets: WaitTarget[]): { wait_command?: string; wait_command_powershell?: string } {
  const tokens = targets.map(waitToken)
  if (!tokens.length || tokens.some((token) => !token)) return {}
  const windows = program.platform === 'win32'
  const slashes = (value: string): string => windows ? value.replaceAll('\\', '/') : value
  const real = (value: string): string | undefined => { try { const path = realpathSync(value); return windows ? path.toLowerCase() : path } catch { return undefined } }
  const found = (program.path ?? '').split(delimiter).filter(Boolean).map((dir) => real(join(dir, windows ? 'node.exe' : 'node'))).find(Boolean)
  const own = real(program.execPath)
  // 由砚自带的 Electron 当 Node 跑时，壳里没有那个环境变量，直接调它会打开窗口
  if (program.electron && !found) return {}
  const node = program.electron || (found && found === own) ? 'node' : quote(slashes(program.execPath))
  const rest = [quote(slashes(program.script)), ...(program.args ?? []).map((arg) => quote(slashes(arg))), 'wait', ...tokens].join(' ')
  const command = `${node} ${rest}`
  return { wait_command: command, ...(windows && /^["']/.test(node) ? { wait_command_powershell: `& ${command}` } : {}) }
}

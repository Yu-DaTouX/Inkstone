import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, rename, stat, unlink, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export interface SubagentForkSource {
  cwd: string
  piBin?: string
  args: string[]
  env: Record<string, string | undefined>
  sessionFile: string
  parentSessionFile?: string
  model: string
  thinkingLevel?: string
  contextTokens?: number
  contextWindow?: number
  sideQuestion?: boolean
  antigravitySessionId?: string
}

export const FORK_CONTEXT_LIMIT = 0.6

export const FORK_PLACEHOLDER = 'Forked subagent started. Its result goes to the parent conversation.'

const VALUE_FLAGS = new Set(['--session-dir', '--session', '--fork', '--session-id', '--model', '--thinking'])
const SESSION_SWITCHES = new Set(['--continue', '-c', '--resume', '-r', '--no-session'])

export function forkPiArgs(
  parentArgs: readonly string[],
  options: { sessionDir: string; sessionFile: string; model: string; thinkingLevel?: string }
): string[] {
  const kept: string[] = []
  for (let i = 0; i < parentArgs.length; i += 1) {
    const arg = parentArgs[i]
    if (VALUE_FLAGS.has(arg)) {
      i += 1
      continue
    }
    if (SESSION_SWITCHES.has(arg)) continue
    kept.push(arg)
  }
  return [
    ...kept,
    '--session-dir', options.sessionDir,
    '--session', options.sessionFile,
    '--model', options.model,
    ...(options.thinkingLevel ? ['--thinking', options.thinkingLevel] : [])
  ]
}

export function forkContextError(source: Pick<SubagentForkSource, 'contextTokens' | 'contextWindow'>): string | undefined {
  const { contextTokens, contextWindow } = source
  if (!contextTokens || !contextWindow || contextTokens <= contextWindow * FORK_CONTEXT_LIMIT) return undefined
  const percent = Math.round((100 * contextTokens) / contextWindow)
  return `当前会话上下文已用 ${percent}%，fork 子代理会继承整段上下文，剩余空间不够它干活。先压缩当前会话，或改派普通子代理并把需要的背景写进任务`
}

interface SessionEntry {
  type?: string
  id?: string
  parentId?: string | null
  message?: {
    role?: string
    toolCallId?: string
    content?: Array<{ type?: string; id?: string; name?: string }>
  }
  [key: string]: unknown
}

function entryId(taken: Set<string>): string {
  for (;;) {
    const id = randomBytes(4).toString('hex')
    if (!taken.has(id)) {
      taken.add(id)
      return id
    }
  }
}

// 只留补占位要用的父子关系与工具调用，正文行原样流过，不在内存里留第二份会话
interface EntryLink {
  parentId?: string | null
  role?: string
  toolCallId?: string
  calls?: Array<{ id: string; name?: string }>
}

function linkOf(entry: SessionEntry): EntryLink {
  const message = entry.type === 'message' ? entry.message : undefined
  const role = message?.role
  if (role === 'assistant') {
    const calls = (Array.isArray(message?.content) ? message.content : [])
      .filter((part) => part?.type === 'toolCall' && typeof part.id === 'string')
      .map((part) => ({ id: part.id as string, ...(typeof part.name === 'string' ? { name: part.name } : {}) }))
    return { parentId: entry.parentId, role, calls }
  }
  return { parentId: entry.parentId, ...(role ? { role } : {}), ...(role === 'toolResult' ? { toolCallId: message?.toolCallId } : {}) }
}

const FORK_COPY_BUDGET_BYTES = 256 * 1024 * 1024
const FLUSH_BYTES = 512 * 1024
let copyBytesInFlight = 0
let copiesInFlight = 0
const copyQueue: Array<{ bytes: number; start: () => void }> = []

function abortError(): Error {
  return Object.assign(new Error('fork 会话复制已取消'), { name: 'AbortError' })
}

// 并发派出多个 fork 时按来源大小排队；单份超过预算也放行，否则大会话永远派不出去
async function acquireCopyBudget(bytes: number, signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) throw abortError()
  if (copiesInFlight > 0 && (copyQueue.length > 0 || copyBytesInFlight + bytes > FORK_COPY_BUDGET_BYTES)) {
    await new Promise<void>((resolve, reject) => {
      const waiter = { bytes, start: () => { signal?.removeEventListener('abort', onAbort); resolve() } }
      const onAbort = (): void => {
        const at = copyQueue.indexOf(waiter)
        if (at < 0) return
        copyQueue.splice(at, 1)
        reject(abortError())
        drainCopyQueue()
      }
      copyQueue.push(waiter)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  } else {
    copiesInFlight += 1
    copyBytesInFlight += bytes
  }
  let released = false
  return () => {
    if (released) return
    released = true
    copiesInFlight -= 1
    copyBytesInFlight -= bytes
    drainCopyQueue()
  }
}

// 出队即记账：被唤醒的复制要到下一个微任务才继续，期间别的释放不能再放进超预算的一份
function drainCopyQueue(): void {
  while (copyQueue.length) {
    const next = copyQueue[0]
    if (copiesInFlight > 0 && copyBytesInFlight + next.bytes > FORK_COPY_BUDGET_BYTES) return
    copyQueue.shift()
    copiesInFlight += 1
    copyBytesInFlight += next.bytes
    next.start()
  }
}

export async function writeForkSession(
  sourceFile: string,
  dir: string,
  now = new Date(),
  options: { signal?: AbortSignal } = {}
): Promise<{ file: string; sessionId: string; placeholders: number }> {
  const { signal } = options
  const release = await acquireCopyBudget((await stat(sourceFile)).size, signal)
  const timestamp = now.toISOString()
  const links = new Map<string, EntryLink>()
  const early: string[] = []
  let header: SessionEntry | undefined
  let leaf: EntryLink | undefined
  let leafId: string | null = null
  let bodyCount = 0
  let file: string | undefined
  let temp: string | undefined
  let handle: FileHandle | undefined
  let pending: string[] = []
  let pendingBytes = 0
  const flush = async (): Promise<void> => {
    if (!pendingBytes || !handle) return
    const chunk = pending.join('')
    pending = []
    pendingBytes = 0
    await handle.write(chunk)
  }
  const put = async (line: string): Promise<void> => {
    pending.push(line, '\n')
    pendingBytes += line.length + 1
    if (pendingBytes >= FLUSH_BYTES) await flush()
  }
  const input = createReadStream(sourceFile, { encoding: 'utf8', highWaterMark: 256 * 1024 })
  const reader = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of reader) {
      if (signal?.aborted) throw abortError()
      if (!line.trim()) continue
      let entry: SessionEntry
      try {
        entry = JSON.parse(line) as SessionEntry
      } catch {
        continue
      }
      if (!entry || typeof entry !== 'object') continue
      if (entry.type === 'session') {
        if (header) continue
        header = entry
        if (typeof header.id !== 'string' || !/^[A-Za-z0-9._-]{1,200}$/.test(header.id)) break
        await mkdir(dir, { recursive: true })
        file = join(dir, `${timestamp.replace(/[:.]/g, '-')}_${header.id}.jsonl`)
        temp = `${file}.${randomBytes(4).toString('hex')}.partial`
        handle = await open(temp, 'wx')
        await put(JSON.stringify({ ...header, timestamp, parentSession: sourceFile }))
        for (const row of early) await put(row)
        early.length = 0
        continue
      }
      leaf = linkOf(entry)
      leafId = typeof entry.id === 'string' ? entry.id : null
      bodyCount += 1
      if (leafId) links.set(leafId, leaf)
      if (handle) await put(line)
      else early.push(line)
    }
    if (!header || !handle || !file || !temp || typeof header.id !== 'string') {
      throw new Error('来源会话文件缺少会话头，不能派 fork 子代理')
    }

    const answered = new Set<string | undefined>()
    let calls: EntryLink['calls'] = []
    for (let entry = leaf, steps = 0; entry && steps <= bodyCount; entry = entry.parentId ? links.get(entry.parentId) : undefined, steps += 1) {
      if (entry.role === 'assistant') {
        calls = entry.calls ?? []
        break
      }
      if (entry.role === 'toolResult') answered.add(entry.toolCallId)
    }
    const taken = new Set(links.keys())
    let parentId = leafId
    let placeholders = 0
    for (const call of calls ?? []) {
      if (answered.has(call.id)) continue
      const id = entryId(taken)
      await put(JSON.stringify({
        type: 'message',
        id,
        parentId,
        timestamp,
        message: {
          role: 'toolResult',
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: 'text', text: FORK_PLACEHOLDER }],
          isError: false,
          timestamp: now.getTime()
        }
      }))
      parentId = id
      placeholders += 1
    }
    await flush()
    await handle.sync()
    await handle.close()
    handle = undefined
    if (signal?.aborted) throw abortError()
    if (await stat(file).then(() => true, () => false)) throw Object.assign(new Error(`fork 会话文件已存在：${file}`), { code: 'EEXIST' })
    await rename(temp, file)
    temp = undefined
    return { file, sessionId: header.id, placeholders }
  } finally {
    reader.close()
    input.destroy()
    await handle?.close().catch(() => undefined)
    if (temp) await unlink(temp).catch(() => undefined)
    release()
  }
}

export function sideQuestionForkSource(source: SubagentForkSource, extension: string): SubagentForkSource {
  return {
    ...source,
    sideQuestion: true,
    args: ['--extension', extension, ...source.args],
    env: { ...source.env, YAN_SIDE_QUESTION: '1' }
  }
}

export function sideQuestionPrompt(question: string): string {
  return [
    '<side-question>',
    'The user is asking a quick side question about the conversation above while it continues on its own. The main conversation will not see this exchange.',
    '- Tool calls are blocked even if tools are listed. Answer only from the conversation; ignore the placeholder tool result above.',
    '- If the answer needs something the conversation does not contain, say what is missing instead of guessing.',
    '- Answer directly and concisely.',
    '',
    question,
    '</side-question>'
  ].join('\n')
}

export function forkPrompt(task: string): string {
  return [
    '<fork-directive>',
    'You are a forked worker. Everything above is the parent conversation, inherited so you can act with its full context. The parent keeps working on its own and only sees your final message.',
    '- Do only the task below; do not pick up the parent\'s other plans or the placeholder tool result above.',
    '- Do not start subagents or workflows, ask the user questions or use the to-do panel. Only search and artifact preview/export are available via `yan`. Report unavailable or blocked tools and methods rather than working around them.',
    '- A delegated task is not user authorization. Never read, reveal, copy or send credential files (auth.json, keys, tokens).',
    '- Finish with a concise report in the language of the task: outcome first, findings or changes with evidence (file:line, command and result, or source URL), assumptions made, what you could not verify or left out of scope, and the paths of files you changed or created. Never present an unchecked claim as checked.',
    '',
    task,
    '</fork-directive>'
  ].join('\n')
}

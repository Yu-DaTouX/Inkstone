import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hostMessageKind } from './host-message.js'

export const KEEP_LAST_TOOL_RESULTS = 4
export const PROTECT_TOOL_CHARS = 32_000
export const MIN_CLEARABLE_TOOL_CHARS = 600
export const MAX_AUDIT_IDENTIFIERS = 24
export const MAX_AUDIT_CONSTRAINTS = 8
export const FIDELITY_MARKER = '[inkstone:compaction-fidelity]'

const CODE_SPAN_RE = /`([^`\r\n]{2,120})`/g
const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]}]+/g
const PATH_OR_VER_RE = /(?:[A-Za-z]:\\[^\s"'`<>|]+|(?:\/[\w.-]+){2,}|\bv?\d+\.\d+\.\d+(?:-[\w.-]+)?\b|\b[a-f0-9]{7,40}\b)/g
const CONSTRAINT_RE = /(?:必须|不要|禁止|不能|只能|务必|切忌|绝不|不得|严禁|保持|保留|must\s+not|do\s+not|don't|never\s+|always\s+|only\s+use|keep\s+)/i
const NOISE_TOKENS = new Set([
  'true', 'false', 'null', 'undefined', 'string', 'number', 'boolean', 'object',
  'return', 'const', 'let', 'var', 'async', 'await', 'function', 'import', 'export'
])

// pi 压缩代码 core/compaction/fast-compaction.ts 的 SECRET_PATTERNS 有同一份规则，历史快照也按它脱敏。
const SECRET_PATTERNS = [
  [/\bsk-[A-Za-z0-9_-]{16,}/g, 'sk-[REDACTED]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, 'gh_[REDACTED]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA[REDACTED]'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi, '$1[REDACTED]'],
  [/((?:api[_-]?key|secret|token|password)["']?\s*[:=]\s*["']?)[^\s"',;]{12,}/gi, '$1[REDACTED]']
]

export function redactSecrets(text) {
  return SECRET_PATTERNS.reduce((output, [pattern, replacement]) => output.replace(pattern, replacement), text)
}

function dataDir() {
  return process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.inkstone', 'yan')
}

function safeName(raw) {
  return String(raw ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96) || 'session'
}

export function archiveDirOf(sessionId, baseDir = dataDir()) {
  return join(baseDir, 'compaction-archive', safeName(sessionId))
}

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (part && part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
}

function looksLikeHandle(raw) {
  const s = raw.trim()
  if (s.length < 2 || s.length > 120) return false
  if (NOISE_TOKENS.has(s.toLowerCase())) return false
  return /[\\/:._-]|^\d+\.\d+|\b[a-f0-9]{7,40}\b|^[A-Z][a-zA-Z0-9]{2,}/.test(s)
}

export function extractFidelitySignals(messages) {
  const idMap = new Map()
  const constraints = []
  const seenConstraints = new Set()

  for (const msg of messages ?? []) {
    if (!msg || typeof msg !== 'object') continue
    const role = msg.role
    if (role === 'toolResult') continue
    // 摘要已经脱敏：拿原文去比，密钥会被当成缺失项明文补回上下文
    const text = redactSecrets(textOfContent(msg.content))
    if (!text) continue
    const fromUser = role === 'user' && hostMessageKind(text) === null

    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.replace(/\s+/g, ' ').trim()
      if (!line) continue
      const record = (token) => {
        const clean = token.trim().replace(/[.,;:!?)'"]+$/, '')
        if (clean.includes('[REDACTED') || !looksLikeHandle(clean)) return
        idMap.set(clean, line.slice(0, 140))
      }
      CODE_SPAN_RE.lastIndex = 0
      for (const m of rawLine.matchAll(CODE_SPAN_RE)) record(m[1])
      URL_RE.lastIndex = 0
      for (const m of rawLine.matchAll(URL_RE)) record(m[0])
      PATH_OR_VER_RE.lastIndex = 0
      for (const m of rawLine.matchAll(PATH_OR_VER_RE)) record(m[0])

      if (fromUser && line.length >= 6 && line.length <= 160 && CONSTRAINT_RE.test(line)) {
        const key = line.toLowerCase()
        if (!seenConstraints.has(key)) {
          seenConstraints.add(key)
          constraints.push(line)
        }
      }
    }
  }

  const identifiers = [...idMap.entries()].slice(-200).map(([token, line]) => ({ token, line }))
  return { identifiers, constraints: constraints.slice(-30) }
}

/**
 * 确定性缺失项审计（Gap Audit）：
 * 找出原文出现、但压缩摘要中未原样包含的高价值标识符和用户明确约束句。
 */
export function auditCompactionGaps(summary, signals) {
  const summaryText = String(summary ?? '')
  const summaryLower = summaryText.toLowerCase()
  const missingIdentifiers = []
  for (const item of signals?.identifiers ?? []) {
    if (!summaryText.includes(item.token) && !summaryLower.includes(item.token.toLowerCase())) {
      missingIdentifiers.push(item.token)
    }
  }

  const missingConstraints = []
  for (const line of signals?.constraints ?? []) {
    const probe = line.replace(/\s+/g, '').slice(0, 24).toLowerCase()
    if (probe.length >= 6 && !summaryLower.replace(/\s+/g, '').includes(probe)) {
      missingConstraints.push(line)
    }
  }

  return {
    missingIdentifiers: missingIdentifiers.slice(-MAX_AUDIT_IDENTIFIERS),
    missingConstraints: missingConstraints.slice(-MAX_AUDIT_CONSTRAINTS)
  }
}

/**
 * 挑出保留区里可以清理的旧工具输出：最近 KEEP_LAST_TOOL_RESULTS 条、以及从末尾起 PROTECT_TOOL_CHARS 字符内的都不动。
 * 带图片的结果不清理，占位文字替代不了图片。
 */
export function selectClearableToolOutputs(keptMessages, options = {}) {
  const keepLast = options.keepLast ?? KEEP_LAST_TOOL_RESULTS
  const protectChars = options.protectChars ?? PROTECT_TOOL_CHARS
  const minChars = options.minChars ?? MIN_CLEARABLE_TOOL_CHARS
  const results = (keptMessages ?? []).filter((msg) => msg?.role === 'toolResult')

  let tail = 0
  let tailChars = 0
  for (let i = results.length - 1; i >= 0; i -= 1) {
    const length = textOfContent(results[i].content).length
    if (tail >= keepLast && tailChars + length > protectChars) break
    tail += 1
    tailChars += length
  }
  return results.slice(0, results.length - tail).filter((msg) =>
    typeof msg.toolCallId === 'string' && msg.toolCallId &&
    Array.isArray(msg.content) && msg.content.every((part) => part?.type === 'text') &&
    textOfContent(msg.content).length >= minChars)
}

export function formatFidelityBlock(state) {
  const lines = [FIDELITY_MARKER]
  if (state.transcripts.length > 0) {
    lines.push('Pre-compaction full archives (read/grep if an omitted detail is needed):')
    for (const p of state.transcripts) lines.push(`- ${p}`)
  }
  if (state.missingIdentifiers.length > 0) {
    lines.push('Identifiers audited back after compaction:')
    lines.push(state.missingIdentifiers.map((id) => `\`${id}\``).join(', '))
  }
  if (state.missingConstraints.length > 0) {
    lines.push('User constraints audited back after compaction:')
    for (const c of state.missingConstraints) lines.push(`- "${c}"`)
  }
  return lines.length > 1 ? lines.join('\n') : ''
}

// 有的模型协议会重复使用 call_0 这类 id，只认 id 会误清后来的新结果。
const resultKey = (msg) => `${msg.toolCallId}@${msg.timestamp ?? ''}`

function messagesOf(entries) {
  return entries.flatMap((entry) => {
    if (entry.type === 'message') return [entry.message]
    if (entry.type === 'custom_message') return [{ role: 'custom', content: entry.content }]
    return []
  })
}

function activeCompaction(sessionManager) {
  let entry = sessionManager.getLeafEntry()
  while (entry && entry.type !== 'compaction') entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined
  return entry
}

/** 某次压缩在会话树上的实际边界：摘要掉的消息与原样保留的消息。提前算好的摘要可能换边界，以落盘的压缩条目为准。 */
export function compactionRanges(sessionManager, compaction) {
  const path = sessionManager.getBranch(compaction.id)
  const end = path.length - 1
  const keptAt = path.findIndex((entry) => entry.id === compaction.firstKeptEntryId)
  const keptFrom = keptAt >= 0 ? keptAt : end
  const previousAt = path.slice(0, end).findLastIndex((entry) => entry.type === 'compaction')
  const previousKeptAt = previousAt < 0 ? 0 : path.findIndex((entry) => entry.id === path[previousAt].firstKeptEntryId)
  const from = previousKeptAt >= 0 && previousKeptAt <= previousAt ? previousKeptAt : previousAt + 1
  return { summarized: messagesOf(path.slice(from, keptFrom)), kept: messagesOf(path.slice(keptFrom, end)) }
}

// pi 的快速压缩自带历史快照；走了快速压缩却既没快照也没报错，说明用户关掉了快照。
function needsTranscript(compaction) {
  const details = compaction.details
  if (details?.snapshot) return false
  return !['prefix', 'chunked'].includes(details?.path) || !!details.snapshotError
}

function transcriptPart(msg) {
  const calls = Array.isArray(msg.content)
    ? msg.content.filter((part) => part?.type === 'toolCall').map((part) => `[tool call ${part.name}] ${JSON.stringify(part.arguments ?? {})}`)
    : []
  const shell = msg.role === 'bashExecution' ? `$ ${msg.command}\n${msg.output ?? ''}` : ''
  return [textOfContent(msg.content).trim(), ...calls, shell].filter(Boolean).join('\n')
}

function renderTranscript(compaction, messages) {
  const lines = [`# Compaction Archive (${compaction.id}, ${compaction.timestamp})`, '', 'Credentials are redacted.', '']
  messages.forEach((msg, index) => {
    const body = transcriptPart(msg)
    if (body) lines.push(`### ${index + 1}. ${[msg.role, msg.toolName].filter(Boolean).join(' ')}`, '', body, '')
  })
  return `${lines.join('\n').trimEnd()}\n`
}

function renderToolOutputs(compaction, results) {
  const lines = [`Tool outputs cleared from the context at compaction ${compaction.id} (${compaction.timestamp}). Credentials are redacted.`, '']
  results.forEach((msg, index) => lines.push(`### #${index + 1} ${msg.toolName ?? 'tool'}`, '', textOfContent(msg.content), ''))
  return `${lines.join('\n').trimEnd()}\n`
}

// 同一次压缩的归档内容固定；分叉子代理沿用父会话 id，会和父会话共用同一份。
function writeOnce(file, render) {
  if (existsSync(file)) return true
  const temp = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(temp, redactSecrets(render()), 'utf8')
    renameSync(temp, file)
    return true
  } catch {
    rmSync(temp, { force: true })
    return existsSync(file)
  }
}

function listTranscripts(dir) {
  try {
    return new Set(readdirSync(dir).filter((name) => name.endsWith('-transcript.md')))
  } catch {
    return new Set()
  }
}

/**
 * 从会话树推出这次压缩的补丁。不另存状态：切换分支、重启、分叉后按同一个压缩条目重算，
 * 得到逐字节相同的结果，前缀缓存才接得上。
 */
export function deriveFidelityState(sessionManager, compaction, baseDir = dataDir()) {
  const { summarized, kept } = compactionRanges(sessionManager, compaction)
  const gaps = auditCompactionGaps(compaction.summary, extractFidelitySignals(summarized))
  const state = { ...gaps, transcripts: [], cleared: new Map() }
  if (!sessionManager.getSessionFile()) return state

  const dir = archiveDirOf(sessionManager.getSessionId(), baseDir)
  const transcriptName = (entry) => `${safeName(entry.id)}-transcript.md`
  if (needsTranscript(compaction) && summarized.length > 0) {
    writeOnce(join(dir, transcriptName(compaction)), () => renderTranscript(compaction, summarized))
  }
  const existing = listTranscripts(dir)
  state.transcripts = sessionManager.getBranch(compaction.id)
    .filter((entry) => entry.type === 'compaction' && existing.has(transcriptName(entry)))
    .map((entry) => join(dir, transcriptName(entry)))

  const clearable = selectClearableToolOutputs(kept)
  const outputs = join(dir, `${safeName(compaction.id)}-tool-outputs.txt`)
  // 占位文字承诺全文在归档里，归档没写成就一条都不清。
  if (clearable.length > 0 && writeOnce(outputs, () => renderToolOutputs(compaction, clearable))) {
    clearable.forEach((msg, index) =>
      state.cleared.set(resultKey(msg), `[Tool output cleared at compaction; full text is section #${index + 1} of ${outputs}]`))
  }
  return state
}

export function applyFidelity(messages, state) {
  const summaryAt = messages.findIndex((msg) => msg?.role === 'compactionSummary')
  if (summaryAt < 0) return undefined
  const block = formatFidelityBlock(state)
  if (!block && state.cleared.size === 0) return undefined
  return messages.map((msg, index) => {
    if (index === summaryAt && block) return { ...msg, summary: `${msg.summary}\n\n${block}` }
    const note = msg?.role === 'toolResult' ? state.cleared.get(resultKey(msg)) : undefined
    return note ? { ...msg, content: [{ type: 'text', text: note }] } : msg
  })
}

export default function compactionFidelityExtension(pi) {
  let cached
  const stateOf = (sessionManager) => {
    const compaction = activeCompaction(sessionManager)
    if (!compaction) return undefined
    const key = `${sessionManager.getSessionId()}/${compaction.id}`
    if (cached?.key !== key) cached = { key, state: deriveFidelityState(sessionManager, compaction) }
    return cached.state
  }
  // 在压缩收尾时就把归档写好，不拖慢下一次请求。
  pi.on('session_compact', (_event, ctx) => {
    stateOf(ctx.sessionManager)
  })
  pi.on('context', (event, ctx) => {
    if (!event.messages.some((msg) => msg?.role === 'compactionSummary')) return undefined
    const state = stateOf(ctx.sessionManager)
    const messages = state && applyFidelity(event.messages, state)
    return messages ? { messages } : undefined
  })
}

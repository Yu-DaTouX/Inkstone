import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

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

function dataDir() {
  return process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.inkstone', 'yan')
}

function safeSessionKey(sessionId) {
  const raw = String(sessionId || process.env.YAN_SESSION_ID || 'session').trim()
  return raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96) || 'session'
}

export function archiveDirOf(sessionId, baseDir = dataDir()) {
  return join(baseDir, 'compaction-archive', safeSessionKey(sessionId))
}

export function fidelityStateFileOf(sessionId, baseDir = dataDir()) {
  return join(archiveDirOf(sessionId, baseDir), 'fidelity-state.json')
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
    const text = textOfContent(msg.content)
    if (!text) continue

    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.replace(/\s+/g, ' ').trim()
      if (!line) continue
      const record = (token) => {
        const clean = token.trim().replace(/[.,;:!?)'"]+$/, '')
        if (!looksLikeHandle(clean)) return
        idMap.set(clean, line.slice(0, 140))
      }
      CODE_SPAN_RE.lastIndex = 0
      for (const m of rawLine.matchAll(CODE_SPAN_RE)) record(m[1])
      URL_RE.lastIndex = 0
      for (const m of rawLine.matchAll(URL_RE)) record(m[0])
      PATH_OR_VER_RE.lastIndex = 0
      for (const m of rawLine.matchAll(PATH_OR_VER_RE)) record(m[0])

      if (role === 'user' && line.length >= 6 && line.length <= 160 && CONSTRAINT_RE.test(line)) {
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
 * 计算 Prompt Cache 友好的旧工具输出清理水位（clearedThroughToolCallId）：
 * 保留最近 KEEP_LAST_TOOL_RESULTS 条或 PROTECT_TOOL_CHARS 字符内的工具输出原样不动，
 * 仅把水位及之前的较老大输出标记为可清理。水位只在下次压缩时前移，避免每轮破坏前缀缓存。
 */
export function computeToolClearWatermark(keptMessages, options = {}) {
  const keepLast = options.keepLast ?? KEEP_LAST_TOOL_RESULTS
  const protectChars = options.protectChars ?? PROTECT_TOOL_CHARS
  const minChars = options.minChars ?? MIN_CLEARABLE_TOOL_CHARS

  const toolResults = []
  for (const msg of keptMessages ?? []) {
    if (!msg || msg.role !== 'toolResult') continue
    const callId = typeof msg.toolCallId === 'string' ? msg.toolCallId : ''
    if (!callId) continue
    const len = textOfContent(msg.content).length
    toolResults.push({ callId, len })
  }
  if (toolResults.length <= keepLast) return null

  let protectedTail = 0
  let protectedChars = 0
  for (let i = toolResults.length - 1; i >= 0; i -= 1) {
    if (protectedTail < keepLast || protectedChars + toolResults[i].len <= protectChars) {
      protectedTail += 1
      protectedChars += toolResults[i].len
    } else {
      break
    }
  }

  const cutoffIndex = toolResults.length - protectedTail - 1
  if (cutoffIndex < 0) return null
  for (let i = cutoffIndex; i >= 0; i -= 1) {
    if (toolResults[i].len >= minChars) return toolResults[i].callId
  }
  return null
}

/**
 * 按固定水位清理旧工具输出：遍历到 clearedThroughToolCallId（含）为止，
 * 超过阈值的工具输出替换为确定性单行占位，不改动水位之后的任何消息。
 */
export function applyToolOutputWatermark(messages, watermarkId, archivePath, minChars = MIN_CLEARABLE_TOOL_CHARS) {
  if (!Array.isArray(messages) || !watermarkId) return null
  const watermarkIdx = messages.findIndex((m) => m?.role === 'toolResult' && m.toolCallId === watermarkId)
  if (watermarkIdx < 0) return null

  let changed = false
  const note = archivePath
    ? `[Tool output cleared at compaction; full output archived at ${archivePath}]`
    : '[Tool output cleared at compaction]'

  const out = messages.map((msg, idx) => {
    if (idx > watermarkIdx || msg?.role !== 'toolResult') return msg
    const text = textOfContent(msg.content)
    if (text.length < minChars || text === note) return msg
    changed = true
    return {
      ...msg,
      content: [{ type: 'text', text: note }]
    }
  })
  return changed ? out : null
}

export function formatFidelityBlock(state) {
  const lines = [FIDELITY_MARKER]
  if (Array.isArray(state.archivePaths) && state.archivePaths.length > 0) {
    lines.push('Pre-compaction full archives (read/grep if an omitted detail is needed):')
    for (const p of state.archivePaths) lines.push(`- ${p}`)
  }
  if (Array.isArray(state.missingIdentifiers) && state.missingIdentifiers.length > 0) {
    lines.push('Identifiers audited back after compaction:')
    lines.push(state.missingIdentifiers.map((id) => `\`${id}\``).join(', '))
  }
  if (Array.isArray(state.missingConstraints) && state.missingConstraints.length > 0) {
    lines.push('User constraints audited back after compaction:')
    for (const c of state.missingConstraints) lines.push(`- "${c}"`)
  }
  return lines.length > 1 ? lines.join('\n') : ''
}

function isCompactionSummaryMessage(msg) {
  if (!msg || typeof msg !== 'object') return false
  if (msg.role === 'compactionSummary' || msg.customType === 'compaction') return true
  if (msg.role === 'user') {
    const text = textOfContent(msg.content)
    return text.includes('The conversation history before this point was compacted') || text.includes('<summary>')
  }
  return false
}

export function injectFidelityIntoContext(messages, state) {
  if (!Array.isArray(messages) || !state) return null
  let current = messages
  let changed = false

  if (state.clearedThroughToolCallId) {
    const cleared = applyToolOutputWatermark(current, state.clearedThroughToolCallId, state.latestArchivePath)
    if (cleared) {
      current = cleared
      changed = true
    }
  }

  const block = formatFidelityBlock(state)
  if (!block) return changed ? current : null

  const summaryIdx = current.findIndex(isCompactionSummaryMessage)
  if (summaryIdx < 0) return changed ? current : null

  const target = current[summaryIdx]
  const existingText = textOfContent(target.content)
  if (existingText.includes(FIDELITY_MARKER)) return changed ? current : null

  const next = current.slice()
  if (typeof target.content === 'string') {
    next[summaryIdx] = { ...target, content: `${target.content}\n\n${block}` }
  } else if (Array.isArray(target.content)) {
    next[summaryIdx] = { ...target, content: [...target.content, { type: 'text', text: `\n\n${block}` }] }
  } else if (typeof target.summary === 'string') {
    next[summaryIdx] = { ...target, summary: `${target.summary}\n\n${block}` }
  } else {
    return changed ? current : null
  }
  return next
}

function renderArchiveMarkdown(sessionId, messages, signals, now) {
  const lines = [
    `# Compaction Archive (${sessionId})`,
    '',
    `- Archived at: ${now.toISOString()}`,
    `- Messages: ${messages.length}`,
    `- Identifiers: ${signals.identifiers.length}`,
    ''
  ]
  if (signals.identifiers.length > 0) {
    lines.push('## Identifiers', '')
    for (const item of signals.identifiers) lines.push(`- \`${item.token}\` — ${item.line}`)
    lines.push('')
  }
  lines.push('## Transcript', '')
  messages.forEach((msg, idx) => {
    const role = msg?.role ?? 'unknown'
    lines.push(`### ${idx + 1}. ${role}`, '')
    const text = textOfContent(msg?.content)
    if (text.trim()) lines.push(text.trim(), '')
  })
  return `${lines.join('\n').trimEnd()}\n`
}

function listArchiveFiles(dir) {
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.md'))
      .sort()
      .map((name) => join(dir, name))
  } catch {
    return []
  }
}

export function loadFidelityState(sessionId, baseDir = dataDir()) {
  const file = fidelityStateFileOf(sessionId, baseDir)
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function saveFidelityState(sessionId, state, baseDir = dataDir()) {
  const file = fidelityStateFileOf(sessionId, baseDir)
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    renameSync(tmp, file)
  } catch {
  }
}

export function createCompactionFidelityController(options = {}) {
  const baseDir = options.baseDir ?? dataDir()
  const now = options.now ?? (() => new Date())
  let pending = null
  let cachedState = undefined
  let cachedSessionId = ''

  const resolveSessionId = (ctxOrEvent) =>
    ctxOrEvent?.sessionId || ctxOrEvent?.session?.id || process.env.YAN_SESSION_ID || 'session'

  const getState = (sessionId) => {
    if (cachedSessionId === sessionId && cachedState !== undefined) return cachedState
    cachedSessionId = sessionId
    cachedState = loadFidelityState(sessionId, baseDir)
    return cachedState
  }

  return {
    onBeforeCompact(event, ctx) {
      const sessionId = resolveSessionId(ctx ?? event)
      const prep = event?.preparation ?? {}
      const toSummarize = Array.isArray(prep.messagesToSummarize) ? prep.messagesToSummarize : []
      const toKeep = Array.isArray(prep.messagesToKeep) ? prep.messagesToKeep : []
      const signals = extractFidelitySignals(toSummarize)
      let archivePath = null
      if (toSummarize.length > 0) {
        try {
          const dir = archiveDirOf(sessionId, baseDir)
          mkdirSync(dir, { recursive: true })
          const seq = String(listArchiveFiles(dir).length + 1).padStart(3, '0')
          const ts = now().toISOString().replace(/[:.]/g, '-').slice(0, 19)
          archivePath = join(dir, `${seq}-${ts}.md`)
          writeFileSync(archivePath, renderArchiveMarkdown(sessionId, toSummarize, signals, now()), 'utf8')
        } catch {
          archivePath = null
        }
      }
      const clearedThroughToolCallId = computeToolClearWatermark(toKeep)
      pending = { sessionId, signals, archivePath, clearedThroughToolCallId }
    },

    onCompact(event, ctx) {
      const sessionId = pending?.sessionId || resolveSessionId(ctx ?? event)
      const summary = event?.compactionEntry?.summary ?? ''
      const dir = archiveDirOf(sessionId, baseDir)
      const archivePaths = listArchiveFiles(dir)
      const signals = pending?.signals ?? { identifiers: [], constraints: [] }
      const gaps = auditCompactionGaps(summary, signals)
      const prev = getState(sessionId)
      const nextState = {
        compactionId: event?.compactionEntry?.id ?? null,
        archivePaths,
        latestArchivePath: pending?.archivePath ?? archivePaths.at(-1) ?? prev?.latestArchivePath ?? null,
        missingIdentifiers: gaps.missingIdentifiers,
        missingConstraints: gaps.missingConstraints,
        clearedThroughToolCallId: pending?.clearedThroughToolCallId ?? prev?.clearedThroughToolCallId ?? null,
        updatedAt: now().toISOString()
      }
      pending = null
      cachedSessionId = sessionId
      cachedState = nextState
      saveFidelityState(sessionId, nextState, baseDir)
      return nextState
    },

    onContext(event, ctx) {
      const sessionId = resolveSessionId(ctx ?? event)
      const state = getState(sessionId)
      if (!state) return undefined
      const messages = injectFidelityIntoContext(event?.messages, state)
      return messages ? { messages } : undefined
    }
  }
}

export default function compactionFidelityExtension(pi) {
  const controller = createCompactionFidelityController()
  pi.on('session_before_compact', (event, ctx) => {
    controller.onBeforeCompact(event, ctx)
  })
  pi.on('session_compact', (event, ctx) => {
    controller.onCompact(event, ctx)
  })
  pi.on('context', (event, ctx) => controller.onContext(event, ctx))
}

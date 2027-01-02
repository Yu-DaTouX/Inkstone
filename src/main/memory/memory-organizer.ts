import { relative } from 'node:path'
import type { ProviderQuota, SessionSummary } from '../../shared/ipc'
import type { MemoryCategory, MemoryEvidenceRef, MemoryScope } from '../../shared/project-memory'
import { pick } from '../../shared/ui-lang'
import { callModel, type ModelCallRequest, type ModelCallResult } from '../model-call'
import type { IndexedUserUtterance } from '../session-index'
import { localDayKey, meetsOrganizedThreshold, type CandidateProposal } from './memory-candidates'
import { isVerifiedRealUserText, verifyEvidenceEntry } from './memory-history'
import { usableText } from './memory-index'
import { projectKey } from './memory-profile'
import type { ProjectMemory } from './project-memory'

export const ORGANIZE_WINDOW_DAYS = 30
export const ORGANIZE_MAX_UTTERANCE_CHARS = 1_500
export const ORGANIZE_MAX_CORPUS_CHARS = 20_000
export const ORGANIZE_MIN_QUOTA_REMAINING_RATIO = 0.2

const FENCED_CODE_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g

export interface OrganizerSessionMeta {
  sessionId: string
  path: string
  relFile: string
  cwd: string
  projectId?: string
}

export interface OrganizeCorpus {
  prompt: string
  hasNewSinceLastRun: boolean
  sessionCount: number
  charCount: number
  bySession: Map<string, OrganizerSessionMeta>
}

export interface RawOrganizedCandidate {
  text: string
  category: MemoryCategory
  scope: MemoryScope
  evidence: Array<{ sessionId: string; entryId: string; quote: string }>
}

export interface QuotaCheckOutcome {
  ok: boolean
  reason?: string
}

/** 剥离代码块并跳过超过 1,500 字的长粘贴，只保留用户自然表达 */
export function cleanUtteranceForOrganize(raw: string): string | null {
  if (!raw || raw.length > ORGANIZE_MAX_UTTERANCE_CHARS) return null
  if (!isVerifiedRealUserText(raw)) return null
  const stripped = raw.replace(FENCED_CODE_RE, ' ').replace(/\s+/g, ' ').trim()
  if (stripped.length < 4 || stripped.length > ORGANIZE_MAX_UTTERANCE_CHARS) return null
  return stripped
}

/**
 * 滑动窗口语料组装：取最近 30 天用户原话（避免“上次只聊 2 个会话、今天第 3 个会话凑不齐跨 2 天”的断层），
 * 同时检查是否有上次整理之后的新增会话；总篇幅严格不超过 20,000 字。
 */
export function buildOrganizeCorpus(
  utterances: readonly IndexedUserUtterance[],
  metas: readonly OrganizerSessionMeta[],
  lastRunAt?: number,
  maxChars = ORGANIZE_MAX_CORPUS_CHARS
): OrganizeCorpus {
  const pathKey = (p: string): string => (process.platform === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p)
  const metaByPath = new Map<string, OrganizerSessionMeta>(metas.map((m) => [pathKey(m.path), m]))
  const bySession = new Map<string, OrganizerSessionMeta>()
  const grouped = new Map<string, Array<{ entryId: string; at: number; text: string }>>()

  let hasNewSinceLastRun = false
  for (const row of utterances) {
    const meta = metaByPath.get(pathKey(row.path))
    if (!meta || !row.entryId) continue
    const cleaned = cleanUtteranceForOrganize(row.text)
    if (!cleaned) continue
    if (!lastRunAt || row.at > lastRunAt) hasNewSinceLastRun = true
    bySession.set(meta.sessionId, meta)
    const list = grouped.get(meta.sessionId)
    if (list) list.push({ entryId: row.entryId, at: row.at, text: cleaned })
    else grouped.set(meta.sessionId, [{ entryId: row.entryId, at: row.at, text: cleaned }])
  }

  const lines: string[] = []
  let chars = 0
  let includedSessions = 0
  // 建议至少要三个会话作依据：一个很长的会话不能把别的全挤掉
  const sessionLimit = Math.floor(maxChars / 3)
  for (const [sessionId, items] of grouped) {
    const meta = bySession.get(sessionId)!
    const header = `## session=${sessionId}${meta.projectId ? ` project=${meta.projectId}` : ''}`
    if (chars + header.length + 2 > maxChars) break
    const sessionLines = [header]
    let sessionChars = header.length + 1
    // 放不下时留最近的；排出来仍按时间顺序
    const recent: string[] = []
    for (const item of [...items].sort((a, b) => b.at - a.at)) {
      const day = item.at > 0 ? localDayKey(item.at) : 'unknown'
      const line = `[${item.entryId}|${day}] ${item.text}`
      if (chars + sessionChars + line.length + 1 > maxChars || sessionChars + line.length + 1 > sessionLimit) break
      recent.unshift(line)
      sessionChars += line.length + 1
    }
    sessionLines.push(...recent)
    if (sessionLines.length > 1) {
      lines.push(...sessionLines, '')
      chars += sessionChars + 1
      includedSessions++
    }
  }

  return {
    prompt: lines.join('\n').trim(),
    hasNewSinceLastRun,
    sessionCount: includedSessions,
    charCount: chars,
    bySession
  }
}

/**
 * 额度校验口径：
 * - 有百分比窗口（如 Claude/Codex 订阅、OpenCode Go、Command Code）且最低剩余 < 20% → 跳过
 * - 支持查询但返回错误 → 保守跳过
 * - 无百分比窗口（按量 API / 本地模型）→ 放行（由每日 1 次上限与用户显式选型控制）
 */
export function checkQuotaEligible(quota: ProviderQuota | null | undefined): QuotaCheckOutcome {
  if (!quota) return { ok: true }
  if (quota.error && quota.supported) {
    return { ok: false, reason: 'quota_error' }
  }
  const windows = (quota.windows ?? []).filter((w) => !w.informational && w.total > 0)
  if (windows.length) {
    const minRatio = Math.min(...windows.map((w) => Math.max(0, (w.total - w.used) / w.total)))
    if (minRatio < ORGANIZE_MIN_QUOTA_REMAINING_RATIO) {
      return { ok: false, reason: 'quota_low' }
    }
    return { ok: true }
  }
  if (quota.currency === 'PERCENT' && typeof quota.total === 'number' && quota.total > 0 && typeof quota.remaining === 'number') {
    if (quota.remaining / quota.total < ORGANIZE_MIN_QUOTA_REMAINING_RATIO) {
      return { ok: false, reason: 'quota_low' }
    }
  }
  return { ok: true }
}

export function parseOrganizerResponse(rawText: string): RawOrganizedCandidate[] {
  const trimmed = rawText.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1] ?? trimmed
  const start = fenced.indexOf('[')
  const end = fenced.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(fenced.slice(start, end + 1))
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const out: RawOrganizedCandidate[] = []
  for (const row of parsed) {
    if (!row || typeof row !== 'object') continue
    const obj = row as Record<string, unknown>
    const text = typeof obj.text === 'string' ? obj.text.replace(/\s+/g, ' ').trim() : ''
    if (!text || Array.from(text).length > 200 || !usableText(text)) continue
    const category: MemoryCategory = obj.category === 'profile' || obj.category === 'project' ? obj.category : 'workflow'
    const scope: MemoryScope = category === 'project' || obj.scope === 'project' ? 'project' : 'global'
    const rawEv = Array.isArray(obj.evidence) ? obj.evidence : []
    const evidence = rawEv
      .map((item) => {
        if (!item || typeof item !== 'object') return null
        const ev = item as Record<string, unknown>
        const sessionId = typeof ev.sessionId === 'string' ? ev.sessionId.trim() : ''
        const entryId = typeof ev.entryId === 'string' ? ev.entryId.trim() : ''
        const quote = typeof ev.quote === 'string' ? ev.quote.trim() : ''
        return sessionId && entryId && quote ? { sessionId, entryId, quote } : null
      })
      .filter((item): item is { sessionId: string; entryId: string; quote: string } => item !== null)
    if (!evidence.length) continue
    out.push({ text, category, scope, evidence })
  }
  return out
}

const ORGANIZE_SYSTEM_PROMPT = [
  'You analyze a user\'s own past messages across multiple sessions to identify ONLY clearly recurring, durable habits, workflow preferences, standing project rules, or factual personal background.',
  'STRICT RULES:',
  '1. Only emit a candidate if the same habit/rule clearly appeared in AT LEAST 3 DIFFERENT sessions across AT LEAST 2 DIFFERENT days.',
  '2. NEVER include one-off task instructions, bug fixes, UI tweak requests, guesses, personality judgments, or secrets.',
  '3. Write `text` as one concise actionable sentence (<=200 chars) in the user\'s language.',
  '4. Category: "workflow" (general working style/communication), "profile" (factual background/environment/interests), or "project" (rules specific to one project).',
  '5. Every candidate MUST cite exact `sessionId`, `entryId`, and verbatim `quote` copied from the provided user lines. Never fabricate quotes.',
  '6. Return ONLY a JSON array (or `[]` if nothing meets the bar):',
  '[{"text":"...","category":"workflow|profile|project","scope":"global|project","evidence":[{"sessionId":"...","entryId":"...","quote":"..."}]}]'
].join('\n')

export interface MemoryOrganizerDeps {
  memory: ProjectMemory
  sessionsRoot: string
  getSettings(): Promise<{ memoryAutoOrganize?: boolean; memoryOrganizeModel?: string }>
  isIdle(): boolean
  listSessions(): Promise<SessionSummary[]>
  recentUserMessages(since: number): Promise<IndexedUserUtterance[]>
  checkQuota?(provider: string): Promise<ProviderQuota | null>
  invokeModel?(req: ModelCallRequest): Promise<ModelCallResult>
  modelRuntime?(): { cwd: string; env: Record<string, string>; piBin?: string; extensions?: string[] }
  now?: () => number
}

export class MemoryOrganizer {
  private running = false
  private readonly now: () => number

  constructor(private readonly deps: MemoryOrganizerDeps) {
    this.now = deps.now ?? Date.now
  }

  isRunning(): boolean {
    return this.running
  }

  async tickAuto(): Promise<{ ran: boolean; skipped?: string }> {
    if (this.running) return { ran: false, skipped: 'running' }
    const settings = await this.deps.getSettings()
    if (settings.memoryAutoOrganize !== true) return { ran: false, skipped: 'disabled' }
    const model = settings.memoryOrganizeModel?.trim()
    if (!model) return { ran: false, skipped: 'no_model' }
    if (!this.deps.isIdle()) return { ran: false, skipped: 'busy' }
    const status = await this.deps.memory.candidates.status()
    const today = localDayKey(this.now())
    if (status.lastRunDay === today) return { ran: false, skipped: 'daily_limit' }
    return this.run({ manual: false, model })
  }

  async run(options: { manual: boolean; model?: string }): Promise<{ ran: boolean; added?: number; skipped?: string }> {
    if (this.running) return { ran: false, skipped: 'running' }
    this.running = true
    try {
      const settings = await this.deps.getSettings()
      const model = (options.model ?? settings.memoryOrganizeModel ?? '').trim()
      if (!model) {
        if (options.manual) {
          throw new Error(pick('请先在下方选择用于整理的模型', 'Select a model for organizing first'))
        }
        return { ran: false, skipped: 'no_model' }
      }
      const now = this.now()
      const status = await this.deps.memory.candidates.status()
      if (!options.manual) {
        if (status.lastRunDay === localDayKey(now)) return { ran: false, skipped: 'daily_limit' }
        const provider = model.split('/', 1)[0]
        if (provider && this.deps.checkQuota) {
          const quota = await this.deps.checkQuota(provider).catch(() => null)
          const check = checkQuotaEligible(quota)
          if (!check.ok) {
            await this.deps.memory.candidates.recordRun({ skippedReason: check.reason })
            return { ran: false, skipped: check.reason }
          }
        }
      }

      const since = now - ORGANIZE_WINDOW_DAYS * 24 * 3600 * 1000
      const [utterances, summaries, existingTexts] = await Promise.all([
        this.deps.recentUserMessages(since),
        this.deps.listSessions(),
        this.deps.memory.existingTexts()
      ])
      const metas: OrganizerSessionMeta[] = summaries
        .filter((s) => !!s.path)
        .map((s) => ({
          sessionId: s.id,
          path: s.path,
          relFile: relative(this.deps.sessionsRoot, s.path),
          cwd: s.cwd,
          ...(s.projectId ? { projectId: s.projectId } : {})
        }))
      const corpus = buildOrganizeCorpus(utterances, metas, status.lastRunAt)
      if (!options.manual && !corpus.hasNewSinceLastRun) {
        return { ran: false, skipped: 'no_new_messages' }
      }
      if (corpus.sessionCount < 3 || !corpus.prompt) {
        await this.deps.memory.candidates.recordRun({ ran: true, skippedReason: 'insufficient_sessions' })
        return { ran: true, added: 0, skipped: 'insufficient_sessions' }
      }

      const existingBlock = existingTexts.length
        ? `\n\nAlready saved habits (do NOT repeat these):\n${existingTexts.slice(0, 60).map((t) => `- ${t}`).join('\n')}`
        : ''
      const request: ModelCallRequest = {
        model,
        system: ORGANIZE_SYSTEM_PROMPT,
        prompt: `User messages from the last ${ORGANIZE_WINDOW_DAYS} days:\n\n${corpus.prompt}${existingBlock}`,
        thinking: 'off',
        timeoutMs: 90_000,
        maxOutputChars: 32_000
      }

      // 调用前就记下今天已用掉一次：失败、超时或中途退出都不会再重试；记不下来就不调用
      if (!options.manual) await this.deps.memory.candidates.recordRun({ attempted: true })
      const response = this.deps.invokeModel
        ? await this.deps.invokeModel(request)
        : await callModel(request, this.deps.modelRuntime!())

      const parsed = parseOrganizerResponse(response.text)
      const verifiedProposals: CandidateProposal[] = []

      for (const candidate of parsed) {
        const verifiedRefs: MemoryEvidenceRef[] = []
        let projectCwd: string | undefined
        let projectId: string | undefined
        for (const ev of candidate.evidence) {
          const meta = corpus.bySession.get(ev.sessionId)
          if (!meta) continue
          const checked = await verifyEvidenceEntry(this.deps.sessionsRoot, {
            sessionId: meta.sessionId,
            file: meta.relFile,
            entryId: ev.entryId,
            quote: ev.quote
          })
          if (!checked) continue
          verifiedRefs.push(checked)
          if (!projectCwd && meta.cwd) projectCwd = meta.cwd
          if (!projectId && meta.projectId) projectId = meta.projectId
        }
        if (!meetsOrganizedThreshold(verifiedRefs)) continue
        const scope: MemoryScope = candidate.category === 'project' ? 'project' : candidate.scope
        verifiedProposals.push({
          text: candidate.text,
          category: candidate.category,
          scope,
          ...(scope === 'project' && (projectId || projectCwd) ? { home: projectKey({ projectId, cwd: projectCwd ?? '' }) } : {}),
          ...(projectCwd ? { sourceCwd: projectCwd } : {}),
          ...(projectId ? { sourceProjectId: projectId } : {}),
          reason: 'organized',
          evidence: verifiedRefs
        })
      }

      // 等模型这段时间里用户可能刚采纳或手动加过，去重要用最新的
      const res = await this.deps.memory.candidates.propose(verifiedProposals, await this.deps.memory.existingTexts())
      await this.deps.memory.candidates.recordRun({ ran: true })
      return { ran: true, added: res.added.length }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      await this.deps.memory.candidates.recordRun({ error: msg }).catch(() => undefined)
      if (options.manual) throw error
      return { ran: false, skipped: 'error' }
    } finally {
      this.running = false
    }
  }
}

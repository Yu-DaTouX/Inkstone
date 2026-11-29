import type { CapabilitySearchResultView } from '../../shared/ipc'
import { CapabilityCommandError } from '../capability-server'
import { pick } from '../../shared/ui-lang'

const DISCOVERY_SOURCE_IDS = new Set(['github-skills', 'npm-registry', 'mcp-registry', 'skill-directory'])

const invalidDiscoveryMessage = (): string => pick('能力目录返回的数据格式无效，请重试', 'The capability catalog returned data in an invalid format; try again')

type DiscoveryData = {
  query: string
  reason: string | null
  sources: Array<{ sourceId: string; ok: boolean; pages: number; candidateCount: number }>
  candidates: Array<{
    candidateId: string
    kind: 'skill' | 'mcp-server'
    title: string
    summary: string
    publisher?: string
    version?: string
    requirements: string[]
    verification: 'metadata-only' | 'source-checked' | 'smoke-passed'
    installKind: 'skill-files' | 'pi-package' | 'mcp-package' | 'remote'
    score: number
    scoreReasons: string[]
  }>
}

export function projectCapabilityDiscovery(rawData: unknown): CapabilitySearchResultView {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    throw new CapabilityCommandError('capability_discovery_invalid', invalidDiscoveryMessage())
  }
  const candidateData = rawData as Record<string, unknown>
  if (typeof candidateData.query !== 'string' || !Array.isArray(candidateData.sources) || !Array.isArray(candidateData.candidates)) {
    throw new CapabilityCommandError('capability_discovery_invalid', invalidDiscoveryMessage())
  }
  const data = candidateData as DiscoveryData
  return {
    query: data.query,
    reason: data.candidates.length === 0 && data.reason
      ? (data.sources.length > 0 && data.sources.every((source) => !source.ok) ? 'unavailable' : 'no-candidates')
      : null,
    sources: data.sources
      .filter((source) => DISCOVERY_SOURCE_IDS.has(source.sourceId))
      .map(({ sourceId, ok, pages, candidateCount }) => ({ sourceId, ok, pages, candidateCount })),
    candidates: data.candidates.map((candidate) => ({
      candidateId: candidate.candidateId,
      kind: candidate.kind,
      title: candidate.title,
      summary: candidate.summary,
      ...(candidate.publisher ? { publisher: candidate.publisher } : {}),
      ...(candidate.version ? { version: candidate.version } : {}),
      requirements: candidate.requirements,
      verification: candidate.verification,
      installKind: candidate.installKind,
      score: candidate.score,
      scoreReasons: candidate.scoreReasons
    }))
  }
}

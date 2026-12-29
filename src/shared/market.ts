import type { PiAdaptFilter, PiCompatLevel, PiCompatReport } from './pi-package-compat'
import type { PiMcpExposure, PiMcpOAuthConfig, PiMcpServerConfig } from './mcp-native'

export interface CuratedSkillRepoInfo {
  repo: string
  label: string
  desc: string
  descEn: string
}

export const DEFAULT_GITHUB_SKILL_REPOS: readonly CuratedSkillRepoInfo[] = [
  {
    repo: 'anthropics/skills',
    label: 'Anthropic Official Skills',
    desc: 'Anthropic 官方维护的文档、设计、工程与工作流技能库',
    descEn: 'Official Anthropic repository of document, design, and engineering skills'
  },
  {
    repo: 'obra/superpowers',
    label: 'Superpowers',
    desc: '高星工程化 Agent 技能集（TDD、系统调试、规划与代码审查）',
    descEn: 'Popular engineering agent skills (TDD, debugging, planning, code review)'
  },
  {
    repo: 'vercel-labs/agent-skills',
    label: 'Vercel Agent Skills',
    desc: 'Vercel 官方前端、React、Next.js 与 Web 性能最佳实践技能',
    descEn: 'Official Vercel skills for React, Next.js, and web best practices'
  },
  {
    repo: 'openai/skills',
    label: 'OpenAI Skills',
    desc: 'OpenAI 官方 Codex / Agent 通用技能集合',
    descEn: 'Official OpenAI repository of general agent skills'
  },
  {
    repo: 'ComposioHQ/awesome-claude-skills',
    label: 'Awesome Claude Skills',
    desc: '社区精选的高频生产力与开发技能合集',
    descEn: 'Community curated collection of productivity and developer skills'
  }
]

export type MarketKind = 'bundle' | 'mcp' | 'skill' | 'pi-package' | 'export'
export type MarketOrigin =
  | 'official'
  | 'custom-catalog'
  | 'mcp-registry'
  | 'github-skills'
  | 'skill-directory'
  | 'npm-pi'
  | 'git-repo'
  | 'local'

export type MarketTrust = 'official' | 'curated' | 'community'
export type MarketCategory = 'all' | 'coding' | 'creative' | 'productivity' | 'proxy' | 'integration' | 'fun'

export interface MarketPrerequisite {
  label: string
  optional?: boolean
}

export interface MarketMcpConfigField {
  key: string
  label: string
  labelEn?: string
  kind: 'text' | 'path' | 'env' | 'secret'
  placeholder?: string
  required?: boolean
}

export interface MarketMcpInstance {
  id: string
  scope: 'global' | 'project'
  enabled: boolean
  connection: string
}

export interface MarketMcpSpec {
  name: string
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  url?: string
  headers?: Record<string, string>
  oauth?: boolean | PiMcpOAuthConfig
  defaultExposure?: PiMcpExposure
  requiredEnv?: string[]
  supportsMultiAccount?: boolean
  accountLabelHint?: string
  configFields?: MarketMcpConfigField[]
  matchTokens?: string[]
}

export interface MarketGithubSkillSpec {
  owner: string
  repo: string
  commit: string
  dir: string
  files: Array<{ path: string; sha: string; size: number }>
}

export interface MarketArchiveSpec {
  id: string
  version: string
  archiveUrl: string
  sha256: string
  size: number
  mcp?: Array<{ id: string; script: string; args?: string[]; feature?: string }>
  skills?: Array<{ name: string; sourceDir: string; feature?: string }>
}

export interface MarketItem {
  id: string
  kind: MarketKind
  origin: MarketOrigin
  trust: MarketTrust
  category: Exclude<MarketCategory, 'all'>
  name: string
  version: string
  desc: string
  target?: string
  hint?: string
  risk?: string
  publisher?: string
  url?: string
  npmUrl?: string
  tags: string[]
  /** 近 30 天 npm 下载量；只有发布在 npm 上的条目才有 */
  downloads?: number
  toolCount?: number
  skillCount?: number
  examples?: string[]
  prerequisites?: MarketPrerequisite[]
  permissions?: string[]
  /** 仅针对 pi-package 提供兼容性评估 */
  compat?: PiCompatReport
  /** 已安装状态摘要 */
  installed: boolean
  enabled?: boolean
  installedVersion?: string
  installedSource?: 'official' | 'user' | 'pi-agent' | 'project' | 'session'
  matchedInstances?: MarketMcpInstance[]
  updateAvailable?: boolean
  scope?: 'user' | 'project' | 'external'
  /** 用于触发具体安装动作的句柄 */
  actionTarget:
    | { type: 'bundled'; id: string }
    | { type: 'minecraft'; id: string }
    | { type: 'export'; id: string }
    | { type: 'codegraph'; id: string }
    | { type: 'pi-package'; source: string }
    | { type: 'mcp'; spec: MarketMcpSpec }
    | { type: 'github-skill'; spec: MarketGithubSkillSpec }
    | { type: 'archive'; spec: MarketArchiveSpec }
    | { type: 'external-link'; url: string }
}

export interface MarketSourceStatus {
  id: MarketOrigin | string
  label: string
  enabled: boolean
  ok: boolean
  count: number
  error?: string
}

export interface MarketCustomCatalogSource {
  id: string
  url: string
  label: string
  enabled: boolean
}

export interface MarketSourcesConfig {
  enableOfficial: boolean
  enableMcpRegistry: boolean
  enableGithubSkills: boolean
  enableNpmPi: boolean
  enableSkillDirectory: boolean
  skillDirectoryUrl: string
  githubSkillRepos: string[]
  customCatalogs: MarketCustomCatalogSource[]
}

export const DEFAULT_MARKET_SOURCES: MarketSourcesConfig = {
  enableOfficial: true,
  enableMcpRegistry: true,
  enableGithubSkills: true,
  enableNpmPi: true,
  enableSkillDirectory: false,
  skillDirectoryUrl: '',
  githubSkillRepos: DEFAULT_GITHUB_SKILL_REPOS.map((entry) => entry.repo),
  customCatalogs: []
}

export interface MarketInstalledSummary {
  bundledCount: number
  mcpCount: number
  mcpActiveCount: number
  skillCount: number
  piPackageCount: number
  updateCount: number
}

export interface MarketOverviewResult {
  ok: boolean
  catalogSource: 'remote' | 'cache' | 'builtin'
  updatedAt: string
  fetchedAt: number | null
  items: MarketItem[]
  installedItems: MarketItem[]
  summary: MarketInstalledSummary
  sources: MarketSourceStatus[]
  config: MarketSourcesConfig
  error?: string
}

export interface MarketSearchRequest {
  query: string
  cwd?: string
  kinds?: MarketKind[]
  origins?: MarketOrigin[]
  hideTuiOnly?: boolean
  offset?: number
  sort?: 'downloads'
}

export interface MarketSearchResponse {
  ok: boolean
  query: string
  detectedInput?: RecognizedMarketInput
  items: MarketItem[]
  sources: MarketSourceStatus[]
  totalNpm: number
  error?: string
}

export interface MarketInstallSkillRequest {
  name: string
  owner: string
  repo: string
  commit: string
  dir: string
  files: Array<{ path: string; sha: string; size: number }>
}

export interface MarketInstallMcpRequest {
  name: string
  command?: string
  args?: string[]
  url?: string
  config?: PiMcpServerConfig
  update?: boolean
  scope: 'global' | 'project'
}

export interface MarketAdaptPiRequest {
  source: string
  local: boolean
  cwd: string
  filter: PiAdaptFilter
}

export interface MarketActionResult {
  ok: boolean
  message?: string
  error?: string
  path?: string
  compat?: PiCompatReport
}

export type RecognizedMarketInput =
  | { kind: 'query'; query: string }
  | { kind: 'npm-package'; source: string; name: string }
  | { kind: 'github-repo'; owner: string; repo: string; url: string; gitSource: string }
  | { kind: 'git-source'; source: string }
  | { kind: 'catalog-url'; url: string }
  | { kind: 'local-path'; path: string }

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[^\s@/\\]+)?$/i
const GH_REPO = /^https?:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})(?:\/.*)?$/i
const LOCAL_PATH = /^(?:\.{1,2}[\\/]|[a-zA-Z]:[\\/]|~[\\/]|\/)/

export function recognizeMarketInput(raw: string): RecognizedMarketInput {
  const text = raw.trim()
  if (!text) return { kind: 'query', query: '' }

  if (text.startsWith('npm:') && NPM_NAME.test(text.slice(4))) {
    const body = text.slice(4)
    return { kind: 'npm-package', source: text, name: body.replace(/@[^@/]+$/, '') }
  }

  const npmWeb = /^https?:\/\/(?:www\.)?npmjs\.com\/package\/((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)(?:\/.*)?$/i.exec(text)
  if (npmWeb) {
    return { kind: 'npm-package', source: `npm:${npmWeb[1]}`, name: npmWeb[1] }
  }

  const gh = GH_REPO.exec(text.replace(/\.git$/i, ''))
  if (gh && gh[2] !== '.' && gh[2] !== '..') {
    const owner = gh[1]
    const repo = gh[2].replace(/\.git$/i, '')
    return {
      kind: 'github-repo',
      owner,
      repo,
      url: `https://github.com/${owner}/${repo}`,
      gitSource: `git:github.com/${owner}/${repo}`
    }
  }

  if (/^(?:git:|ssh:\/\/)/i.test(text) && !/\s/.test(text)) {
    return { kind: 'git-source', source: text }
  }

  if (/^https:\/\/[^\s]+\.json(?:\?[^\s]*)?$/i.test(text)) {
    return { kind: 'catalog-url', url: text }
  }

  if (LOCAL_PATH.test(text) && !/\s/.test(text)) {
    return { kind: 'local-path', path: text }
  }

  return { kind: 'query', query: text }
}

export function compatRank(level: PiCompatLevel | undefined): number {
  switch (level) {
    case 'verified': return 0
    case 'likely': return 1
    case 'adapted': return 2
    case 'unsupported':
    case 'tui-only': return 4
    default: return 3
  }
}

export function isTerminalOnly(item: MarketItem): boolean {
  return item.kind === 'pi-package' && (item.compat?.level === 'tui-only' ||
    !!item.compat?.issues.some(issue => issue.kind === 'tui-theme-only'))
}

// 只重排 pi 包所在的位置，保留混合列表中其他类型的顺序。
export function rankPiPackages(items: readonly MarketItem[]): MarketItem[] {
  const packages = items.filter(item => item.kind === 'pi-package')
    .sort((a, b) => compatRank(a.compat?.level) - compatRank(b.compat?.level))
  let index = 0
  return items.map(item => item.kind === 'pi-package' ? packages[index++]! : item)
}

// 只在 pi 包、MCP 各自占的位置里重排；没有下载量的排在同类最后，保持原有先后。
export function rankByDownloads(items: readonly MarketItem[]): MarketItem[] {
  const queues = new Map((['pi-package', 'mcp'] as const).map((kind) => [
    kind as MarketKind,
    items.filter((item) => item.kind === kind).sort((a, b) => (b.downloads ?? -1) - (a.downloads ?? -1))
  ]))
  return items.map((item) => queues.get(item.kind)?.shift() ?? item)
}

export function installedNpmCompat(items: readonly MarketItem[], source: string, version: string): PiCompatReport | undefined {
  if (!version || !source.startsWith('npm:')) return undefined
  const name = canonicalPiPackageName(source)
  return items.find(item =>
    item.installed && item.actionTarget.type === 'pi-package' && item.origin === 'npm-pi' &&
    item.installedVersion === version && canonicalPiPackageName(item.actionTarget.source) === name &&
    item.compat && !item.compat.estimated && (!item.compat.inspectedVersion || item.compat.inspectedVersion === version)
  )?.compat
}

export function canonicalPiPackageName(source: string): string {
  const raw = String(source ?? '').trim()
  if (!raw) return ''
  if (raw.startsWith('npm:')) {
    const body = raw.slice(4)
    if (body.startsWith('@')) {
      const slash = body.indexOf('/')
      const at = slash > 0 ? body.indexOf('@', slash + 1) : -1
      return (at > 0 ? body.slice(0, at) : body).toLowerCase()
    }
    const at = body.indexOf('@')
    return (at > 0 ? body.slice(0, at) : body).toLowerCase()
  }
  return raw.replace(/(?:\.git)?(?:[#@][^/#@]+)?$/, '').toLowerCase()
}

export function canonicalSkillName(name: string): string {
  return String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
}

export function mcpMatchesSpec(
  service: { name: string; connection: string; transport: 'stdio' | 'http' },
  spec: MarketMcpSpec
): boolean {
  const svcName = service.name.toLowerCase()
  const baseName = spec.name.toLowerCase()
  if (svcName === baseName || svcName.startsWith(`${baseName}-`) || svcName.startsWith(`${baseName}_`)) return true
  const conn = service.connection.toLowerCase()
  if (spec.url) {
    try {
      const target = new URL(spec.url)
      const actual = new URL(service.connection)
      if (target.hostname.toLowerCase() === actual.hostname.toLowerCase() && target.pathname.replace(/\/+$/, '') === actual.pathname.replace(/\/+$/, '')) {
        return true
      }
    } catch {}
  }
  if (spec.matchTokens?.some((token) => conn.includes(token.toLowerCase()) || svcName.includes(token.toLowerCase()))) {
    return true
  }
  const pkgArg = (spec.args ?? []).find((arg) => arg.startsWith('@') || arg.includes('mcp'))
  if (pkgArg) {
    const bare = pkgArg.replace(/@latest$/i, '').replace(/@\d[\w.-]*$/, '').toLowerCase()
    if (bare.length >= 4 && conn.includes(bare)) return true
  }
  return false
}

export function marketItemDedupeKey(item: MarketItem): string {
  if (item.actionTarget.type === 'pi-package') {
    return `pi:${canonicalPiPackageName(item.actionTarget.source)}`
  }
  if (item.kind === 'skill') {
    return `skill:${canonicalSkillName(item.name)}`
  }
  if (item.actionTarget.type === 'mcp') {
    return `mcp:${item.actionTarget.spec.name.toLowerCase()}`
  }
  if (item.actionTarget.type === 'codegraph') {
    return 'mcp:codegraph'
  }
  if (item.actionTarget.type === 'bundled' || item.actionTarget.type === 'minecraft' || item.actionTarget.type === 'export') {
    return `official:${item.actionTarget.id}`
  }
  return item.id
}

export function dedupeMarketItems(items: readonly MarketItem[]): MarketItem[] {
  const byKey = new Map<string, MarketItem>()
  const trustScore = { official: 3, curated: 2, community: 1 } as const
  for (const item of items) {
    const key = marketItemDedupeKey(item)
    const prev = byKey.get(key)
    if (!prev) {
      byKey.set(key, item)
      continue
    }
    const prevWins =
      trustScore[prev.trust] > trustScore[item.trust] ||
      (trustScore[prev.trust] === trustScore[item.trust] && (prev.desc.length >= item.desc.length))
    const winner = prevWins ? prev : item
    const loser = prevWins ? item : prev
    const mergedInstances = [
      ...(winner.matchedInstances ?? []),
      ...(loser.matchedInstances ?? [])
    ].filter((inst, idx, arr) => arr.findIndex((x) => x.id === inst.id && x.scope === inst.scope) === idx)
    byKey.set(key, {
      ...winner,
      installed: winner.installed || loser.installed,
      enabled: winner.enabled ?? loser.enabled,
      ...((winner.downloads ?? loser.downloads) !== undefined ? { downloads: winner.downloads ?? loser.downloads } : {}),
      installedVersion: winner.installedVersion ?? loser.installedVersion,
      installedSource: winner.installedSource ?? loser.installedSource,
      ...(mergedInstances.length ? { matchedInstances: mergedInstances } : {})
    })
  }
  return [...byKey.values()]
}

export function normalizeMarketSourcesConfig(raw: unknown): MarketSourcesConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_MARKET_SOURCES, githubSkillRepos: [...DEFAULT_MARKET_SOURCES.githubSkillRepos], customCatalogs: [] }
  const obj = raw as Record<string, unknown>
  const repos = Array.isArray(obj.githubSkillRepos)
    ? [...new Set(obj.githubSkillRepos.filter((v): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(v.trim())).map((v) => v.trim()))].slice(0, 20)
    : [...DEFAULT_MARKET_SOURCES.githubSkillRepos]
  const customCatalogs: MarketCustomCatalogSource[] = Array.isArray(obj.customCatalogs)
    ? obj.customCatalogs.flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return []
        const item = entry as Record<string, unknown>
        const url = typeof item.url === 'string' ? item.url.trim() : ''
        if (!/^https:\/\/[^\s]{4,400}$/.test(url)) return []
        const id = typeof item.id === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(item.id) ? item.id : url.slice(0, 48)
        const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 60) : new URL(url).hostname
        return [{ id, url, label, enabled: item.enabled !== false }]
      }).slice(0, 12)
    : []
  const skillDirectoryUrl = typeof obj.skillDirectoryUrl === 'string' && /^https:\/\/[^\s]{4,400}$/.test(obj.skillDirectoryUrl.trim())
    ? obj.skillDirectoryUrl.trim()
    : ''
  return {
    enableOfficial: obj.enableOfficial !== false,
    enableMcpRegistry: obj.enableMcpRegistry !== false,
    enableGithubSkills: obj.enableGithubSkills !== false,
    enableNpmPi: obj.enableNpmPi !== false,
    enableSkillDirectory: obj.enableSkillDirectory === true && !!skillDirectoryUrl,
    skillDirectoryUrl,
    githubSkillRepos: repos,
    customCatalogs
  }
}

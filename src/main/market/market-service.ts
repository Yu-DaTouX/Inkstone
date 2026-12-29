import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { loadPluginCatalog } from '../plugin-catalog'
import { CODEGRAPH_PACKAGE, codegraphStatus, searchPiPackages, searchPiPackagesByDownloads } from '../plugin-market'
import { npmMonthlyDownloads, npmPackageOfCommand } from './npm-downloads'
import { listPackages, packageDirOf } from '../packages'
import { PI_AGENT_DIR, YAN_DIR } from '../paths'
import { allUserSkillPaths, disabledUserSkillNames } from '../user-skills'
import { fetchGithubSkillFiles, parseSkillRepo, searchGithubSkills } from '../capabilities/github-skills'
import { discoverCapabilities, mcpCandidateOf, MCP_REGISTRY_URL } from '../capabilities/discovery/discover'
import { readBoundedStream } from '../net/response-body'
import { installAcquiredSkill, parseSkillFrontmatter, reviewAcquiredSkill } from '../capabilities/acquired-skills'
import { pluginText, type PluginCatalogEntry } from '../../shared/plugin-catalog'
import { assessPiPackageMeta } from '../../shared/pi-package-compat'
import { curatedMcpMarketItems, filterRegistryCandidates } from '../../shared/market-curated'
import {
  canonicalPiPackageName,
  canonicalSkillName,
  rankByDownloads,
  rankPiPackages,
  installedNpmCompat,
  isTerminalOnly,
  dedupeMarketItems,
  mcpMatchesSpec,
  recognizeMarketInput,
  type MarketActionResult,
  type MarketAdaptPiRequest,
  type MarketCategory,
  type MarketInstallMcpRequest,
  type MarketInstallSkillRequest,
  type MarketItem,
  type MarketKind,
  type MarketOverviewResult,
  type MarketSearchRequest,
  type MarketSearchResponse,
  type MarketSourceStatus,
  type MarketSourcesConfig
} from '../../shared/market'
import type { MinecraftPluginStatus } from '../../shared/plugin-market'
import type { McpSettingsMutation, McpSettingsResult, McpSettingsSnapshot } from '../../shared/mcp-settings'
import { pick, uiLang } from '../../shared/ui-lang'
import { readMarketSourcesConfig, saveMarketSourcesConfig } from './sources-store'
import { applyPiPackageFilter, inspectPiPackageDir } from './pi-compat'
import { fetchCustomCatalog } from './custom-catalog'
import { probeLocalPluginDir } from './source-probe'
import { installArchivePlugin, removeArchivePlugin, type ArchivePluginPaths, type ArchivePluginSpec } from './archive-installer'
import { ensureNodeLauncher, nodeLauncherPath } from '../yan-cli'

export interface MarketServiceDeps {
  fetch: typeof fetch
  dataDir?: string
  agentDir?: string
  bundledStatus(id: string): Promise<{ ok: boolean; installed?: boolean; error?: string }>
  minecraftStatus(): Promise<MinecraftPluginStatus | null>
  mcpSnapshot(): Promise<McpSettingsSnapshot | null>
  mcpChange(mutation: McpSettingsMutation): Promise<McpSettingsResult>
  reloadMcp?(): Promise<void>
}

function defaultCategory(entry: PluginCatalogEntry): Exclude<MarketCategory, 'all'> {
  if (entry.category) return entry.category
  if (entry.id === 'comfyui') return 'creative'
  if (entry.id === 'voice-input') return 'productivity'
  if (entry.id === 'desktop-pet') return 'fun'
  if (entry.id === 'commandcode-proxy') return 'proxy'
  if (entry.id === 'inkstone-minecraft') return 'coding'
  return 'integration'
}

function catalogEntryKind(entry: PluginCatalogEntry): MarketKind {
  if (entry.kind === 'export') return 'export'
  if (entry.kind === 'mcp' || entry.id === 'inkstone-minecraft') return 'bundle'
  return 'bundle'
}

function catalogEntryToItem(
  entry: PluginCatalogEntry,
  lang: string,
  installed: boolean,
  extra: Partial<MarketItem> = {}
): MarketItem {
  const copy = pluginText(entry, lang)
  const examples = entry.examples?.[lang === 'en-US' ? 'en-US' : 'zh-CN'] ?? entry.examples?.['zh-CN'] ?? entry.examples?.['en-US']
  const actionTarget: MarketItem['actionTarget'] =
    entry.id === 'inkstone-minecraft'
      ? { type: 'minecraft', id: entry.id }
      : entry.kind === 'export'
        ? { type: 'export', id: entry.id }
        : entry.kind === 'bundled' || entry.kind === 'pet'
          ? { type: 'bundled', id: entry.id }
          : { type: 'external-link', url: entry.url }

  return {
    id: `official:${entry.id}`,
    kind: catalogEntryKind(entry),
    origin: 'official',
    trust: 'official',
    category: defaultCategory(entry),
    name: copy.name ?? entry.name,
    version: entry.version,
    desc: copy.desc,
    ...(copy.target ? { target: copy.target } : {}),
    ...(copy.hint ? { hint: copy.hint } : {}),
    ...(copy.risk ? { risk: copy.risk } : {}),
    publisher: 'Inkstone',
    url: entry.url,
    tags: entry.tags ?? [],
    ...(entry.toolCount !== undefined ? { toolCount: entry.toolCount } : {}),
    ...(entry.skillCount !== undefined ? { skillCount: entry.skillCount } : {}),
    ...(examples ? { examples } : {}),
    ...(entry.permissions ? { permissions: entry.permissions } : {}),
    installed,
    scope: entry.kind === 'export' ? 'external' : 'user',
    actionTarget,
    ...extra
  }
}

function codegraphOfficialItem(configured: boolean, cliInstalled: boolean, lang: string): MarketItem {
  const en = lang === 'en-US'
  return {
    id: 'official:codegraph',
    kind: 'mcp',
    origin: 'official',
    trust: 'curated',
    category: 'coding',
    name: 'CodeGraph',
    version: '',
    desc: en
      ? 'Builds a local symbol & call-graph index so the agent navigates large repos accurately.'
      : '为项目代码建立本地符号与调用链图谱，让 Agent 精准定位跨文件调用。',
    target: en
      ? 'Adds codegraph serve --mcp to pi mcp.json. Requires @colbymchenry/codegraph CLI.'
      : '将 codegraph serve --mcp 写入 pi 的 mcp.json，需本机已安装 @colbymchenry/codegraph CLI。',
    publisher: 'colbymchenry',
    url: 'https://www.npmjs.com/package/@colbymchenry/codegraph',
    tags: ['codegraph', 'mcp', 'ast', 'graph', 'coding'],
    toolCount: 8,
    prerequisites: [{
      label: cliInstalled
        ? (en ? 'codegraph CLI detected' : '已检测到 codegraph CLI')
        : (en ? 'Install CLI: npm i -g @colbymchenry/codegraph' : '需先安装 CLI：npm i -g @colbymchenry/codegraph')
    }],
    permissions: [en ? 'Writes pi mcp.json' : '写入 pi 的 mcp.json', en ? 'Reads indexed repository files' : '读取并索引项目源码'],
    installed: configured,
    enabled: configured,
    scope: 'user',
    actionTarget: { type: 'codegraph', id: 'codegraph' }
  }
}

async function scanSkillDir(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => join(dir, entry.name, 'SKILL.md'))
    .filter((file) => existsSync(file))
}

async function listInstalledSkillItems(dataDir: string, agentDir: string, cwd: string): Promise<MarketItem[]> {
  const disabled = await disabledUserSkillNames(dataDir).catch(() => new Set<string>())
  const candidates: Array<{ file: string; source: 'user' | 'pi-agent' | 'project' | 'session'; scope: 'user' | 'project' }> = []

  for (const file of await allUserSkillPaths(dataDir).catch(() => [] as string[])) {
    candidates.push({ file, source: 'user', scope: 'user' })
  }
  for (const file of await scanSkillDir(join(agentDir, 'skills'))) {
    candidates.push({ file, source: 'pi-agent', scope: 'user' })
  }
  if (cwd) {
    for (const dir of [join(cwd, '.pi', 'skills'), join(cwd, '.agents', 'skills')]) {
      for (const file of await scanSkillDir(dir)) {
        candidates.push({ file, source: 'project', scope: 'project' })
      }
    }
  }
  // 扫描之前会话里安装过的会话级技能
  const sessionRoot = join(dataDir, 'capabilities', 'session-skills')
  const sessions = await readdir(sessionRoot, { withFileTypes: true }).catch(() => [])
  for (const sess of sessions.slice(0, 60)) {
    if (!sess.isDirectory() || sess.name.startsWith('.')) continue
    for (const file of await scanSkillDir(join(sessionRoot, sess.name))) {
      candidates.push({ file, source: 'session', scope: 'user' })
    }
  }

  const seen = new Set<string>()
  const out: MarketItem[] = []
  const sourceLabels: Record<'user' | 'pi-agent' | 'project' | 'session', string> = {
    user: pick('用户技能', 'User skill'),
    'pi-agent': pick('pi 全局目录（手动安装）', 'pi global skills (manual)'),
    project: pick('当前项目技能', 'Project skill'),
    session: pick('历史会话已安装', 'Installed in previous session')
  }

  for (const entry of candidates) {
    const dir = dirname(entry.file)
    const slug = basename(dir)
    const text = await readFile(entry.file, 'utf8').catch(() => '')
    const meta = parseSkillFrontmatter(text)
    const name = meta.name || slug
    const key = canonicalSkillName(name)
    if (seen.has(key)) continue
    seen.add(key)

    const sourceMeta = await readFile(join(dir, '.inkstone-skill.json'), 'utf8')
      .then((raw) => JSON.parse(raw) as { repository?: string; url?: string; commit?: string; candidateId?: string })
      .catch(() => null)
    out.push({
      id: `installed:skill:${entry.source}:${key}`,
      kind: 'skill',
      origin: sourceMeta?.repository ? 'github-skills' : 'local',
      trust: sourceMeta?.repository ? 'community' : 'curated',
      category: 'productivity',
      name,
      version: sourceMeta?.commit ? sourceMeta.commit.slice(0, 7) : '',
      desc: meta.description || sourceLabels[entry.source],
      ...(sourceMeta?.url || sourceMeta?.repository ? { url: sourceMeta.url ?? sourceMeta.repository } : {}),
      tags: ['skill', entry.source],
      skillCount: 1,
      installed: true,
      installedSource: entry.source,
      enabled: entry.source === 'user' ? !disabled.has(slug) : true,
      scope: entry.scope,
      actionTarget: { type: 'external-link', url: sourceMeta?.url ?? sourceMeta?.repository ?? '' }
    })
  }
  return out
}

async function listInstalledPiItems(cwd: string, agentDir: string): Promise<MarketItem[]> {
  const listing = listPackages(cwd, agentDir)
  if (!listing.ok) return []
  return Promise.all(listing.entries.map(async (entry): Promise<MarketItem> => {
    const compat = entry.path
      ? await inspectPiPackageDir(entry.path, entry.source)
      : assessPiPackageMeta({ name: entry.name, description: entry.description ?? '' })
    return {
      id: `installed:pi:${entry.scope}:${entry.source}`,
      kind: 'pi-package',
      origin: entry.source.startsWith('npm:') ? 'npm-pi' : entry.source.startsWith('git:') || entry.source.startsWith('http') ? 'git-repo' : 'local',
      trust: 'community',
      category: 'coding',
      name: entry.name,
      version: entry.version ?? '',
      desc: entry.description ?? entry.source,
      ...(entry.repository ? { url: entry.repository } : {}),
      tags: ['pi-package', entry.scope],
      compat,
      installed: entry.installed,
      enabled: entry.installed,
      installedVersion: entry.version ?? undefined,
      scope: entry.scope,
      actionTarget: { type: 'pi-package', source: entry.source }
    }
  }))
}

async function listInstalledMcpItems(deps: MarketServiceDeps): Promise<{
  items: MarketItem[]
  raw: Array<{ name: string; scope: 'global' | 'project'; enabled: boolean; connection: string; transport: 'stdio' | 'http' }>
  activeCount: number
}> {
  const snapshot = await deps.mcpSnapshot().catch(() => null)
  if (!snapshot) return { items: [], raw: [], activeCount: 0 }
  const allServices = [...snapshot.global, ...snapshot.projectServices]
  const items: MarketItem[] = []
  const raw: Array<{ name: string; scope: 'global' | 'project'; enabled: boolean; connection: string; transport: 'stdio' | 'http' }> = []
  let activeCount = 0
  for (const svc of allServices) {
    if (svc.inherited || svc.special || svc.name === 'inkstone-minecraft' || svc.name === 'inkstone-minecraft-dev') continue
    if (svc.enabled) activeCount++
    raw.push({ name: svc.name, scope: svc.scope, enabled: svc.enabled, connection: svc.connection, transport: svc.transport })
    items.push({
      id: `installed:mcp:${svc.scope}:${svc.name}`,
      kind: 'mcp',
      origin: 'local',
      trust: svc.name === 'codegraph' ? 'curated' : 'community',
      category: 'integration',
      name: svc.title || svc.name,
      version: '',
      desc: `${svc.transport === 'http' ? pick('远程 MCP 服务', 'Remote MCP server') : pick('本地 MCP 命令', 'Local MCP command')} · ${svc.connection}`,
      tags: ['mcp', svc.scope, svc.transport],
      installed: true,
      installedSource: svc.scope === 'project' ? 'project' : 'user',
      enabled: svc.enabled,
      scope: svc.scope === 'project' ? 'project' : 'user',
      actionTarget: {
        type: 'mcp',
        spec: {
          name: svc.name,
          transport: svc.transport,
          ...(svc.transport === 'http' ? { url: svc.connection } : { command: svc.connection })
        }
      }
    })
  }
  return { items, raw, activeCount }
}

function matchesFilter(item: MarketItem, query: string): boolean {
  if (!query) return true
  const needle = query.toLowerCase()
  return [item.name, item.desc, item.publisher ?? '', item.id, ...item.tags].some((text) => text.toLowerCase().includes(needle))
}

export async function getMarketOverview(
  deps: MarketServiceDeps,
  opts: { cwd?: string; refresh?: boolean } = {}
): Promise<MarketOverviewResult> {
  const dataDir = deps.dataDir ?? YAN_DIR
  const agentDir = deps.agentDir ?? PI_AGENT_DIR
  const cwd = opts.cwd ?? ''
  const lang = uiLang()
  const config = await readMarketSourcesConfig(dataDir)
  const sources: MarketSourceStatus[] = []
  const items: MarketItem[] = []

  const [catalogView, mcStatus, cgStatus, installedMcp, installedSkills, installedPi] = await Promise.all([
    config.enableOfficial ? loadPluginCatalog(opts.refresh === true, deps.fetch) : Promise.resolve(null),
    deps.minecraftStatus().catch(() => null),
    codegraphStatus(agentDir, cwd).catch(() => ({ cliInstalled: false, configured: false })),
    listInstalledMcpItems(deps),
    listInstalledSkillItems(dataDir, agentDir, cwd),
    listInstalledPiItems(cwd, agentDir)
  ])

  let bundledInstalledCount = 0
  let updateCount = 0

  if (catalogView) {
    const resolvedOfficial = await Promise.all(catalogView.plugins.map(async (entry) => {
      if (entry.id === 'inkstone-minecraft') {
        const installed = mcStatus?.installed === true
        if (installed) bundledInstalledCount++
        if (mcStatus?.updateAvailable) updateCount++
        return catalogEntryToItem(entry, lang, installed, {
          enabled: mcStatus?.configured === true,
          installedVersion: mcStatus?.installedVersion,
          updateAvailable: mcStatus?.updateAvailable === true
        })
      }
      if (entry.kind === 'bundled' || entry.kind === 'pet') {
        const status = await deps.bundledStatus(entry.id).catch(() => ({ ok: false, installed: false }))
        const installed = status.installed === true
        if (installed) bundledInstalledCount++
        return catalogEntryToItem(entry, lang, installed, { enabled: installed })
      }
      return catalogEntryToItem(entry, lang, false)
    }))
    items.push(...resolvedOfficial)
    items.push(codegraphOfficialItem(cgStatus.configured, cgStatus.cliInstalled, lang))
    const curatedMcps = curatedMcpMarketItems(lang, installedMcp.raw)
    items.push(...curatedMcps)
    sources.push({
      id: 'official',
      label: pick('砚官方目录', 'Inkstone Official'),
      enabled: true,
      ok: true,
      count: resolvedOfficial.length + 1 + curatedMcps.length
    })
  } else {
    sources.push({ id: 'official', label: pick('砚官方目录', 'Inkstone Official'), enabled: false, ok: true, count: 0 })
  }

  const enabledCustom = config.customCatalogs.filter((item) => item.enabled)
  if (enabledCustom.length > 0) {
    const fetched = await Promise.all(enabledCustom.map(async (source) => {
      const res = await fetchCustomCatalog(source, deps.fetch)
      return { source, ...res }
    }))
    for (const entry of fetched) {
      items.push(...entry.items)
      sources.push({
        id: `custom:${entry.source.id}`,
        label: entry.source.label,
        enabled: true,
        ok: !entry.error,
        count: entry.items.length,
        ...(entry.error ? { error: entry.error } : {})
      })
    }
  }

  sources.push(
    { id: 'mcp-registry', label: 'MCP Registry', enabled: config.enableMcpRegistry, ok: true, count: 0 },
    { id: 'github-skills', label: `GitHub Skills (${config.githubSkillRepos.length})`, enabled: config.enableGithubSkills, ok: true, count: 0 },
    { id: 'npm-pi', label: 'npm pi-package', enabled: config.enableNpmPi, ok: true, count: 0 }
  )

  const installedOfficial = items.filter((item) => item.origin === 'official' && item.installed)
  const installedItems: MarketItem[] = dedupeMarketItems([
    ...installedOfficial,
    ...installedMcp.items,
    ...installedSkills,
    ...installedPi
  ])

  return {
    ok: true,
    catalogSource: catalogView?.source ?? 'builtin',
    updatedAt: catalogView?.updatedAt ?? '',
    fetchedAt: catalogView?.fetchedAt ?? null,
    items,
    installedItems,
    summary: {
      bundledCount: bundledInstalledCount,
      mcpCount: installedMcp.items.length,
      mcpActiveCount: installedMcp.activeCount,
      skillCount: installedSkills.length,
      piPackageCount: installedPi.length,
      updateCount
    },
    sources,
    config
  }
}

let mcpBrowseCache: { at: number; items: ReturnType<typeof mcpCandidateOf>[] } | null = null

async function browseMcpRegistry(fetchImpl: typeof fetch) {
  if (mcpBrowseCache && Date.now() - mcpBrowseCache.at < 5 * 60_000) {
    return filterRegistryCandidates(
      mcpBrowseCache.items.filter((item): item is NonNullable<typeof item> => item !== null),
      { browseMode: true }
    )
  }
  const url = new URL(MCP_REGISTRY_URL)
  url.searchParams.set('limit', '60')
  url.searchParams.set('version', 'latest')
  const res = await fetchImpl(url.href, {
    signal: AbortSignal.timeout(15_000),
    headers: { accept: 'application/json' }
  })
  if (!res.ok) throw new Error(`MCP Registry HTTP ${res.status}`)
  if (!res.body) throw new Error('MCP Registry empty response')
  const bytes = await readBoundedStream(res.body, 2 * 1024 * 1024)
  if (!bytes) throw new Error('MCP Registry response too large')
  const body = JSON.parse(bytes.toString('utf8')) as { servers?: unknown[] }
  const now = new Date().toISOString()
  const parsed = (Array.isArray(body.servers) ? body.servers : []).map((srv) => mcpCandidateOf(srv, now))
  mcpBrowseCache = { at: Date.now(), items: parsed }
  return filterRegistryCandidates(
    parsed.filter((item): item is NonNullable<typeof item> => item !== null),
    { browseMode: true }
  )
}

export async function searchMarket(
  deps: MarketServiceDeps,
  request: MarketSearchRequest
): Promise<MarketSearchResponse> {
  const dataDir = deps.dataDir ?? YAN_DIR
  const agentDir = deps.agentDir ?? PI_AGENT_DIR
  const cwd = request.cwd ?? ''
  const rawQuery = String(request.query ?? '').trim().slice(0, 300)
  const detected = recognizeMarketInput(rawQuery)
  const config = await readMarketSourcesConfig(dataDir)
  const kinds = request.kinds && request.kinds.length > 0 ? new Set(request.kinds) : null
  const origins = request.origins && request.origins.length > 0 ? new Set(request.origins) : null

  const wantOrigin = (origin: MarketItem['origin']): boolean => !origins || origins.has(origin)
  const wantKind = (kind: MarketKind): boolean => !kinds || kinds.has(kind)

  const [overview, installedPi, installedSkills, installedMcp] = await Promise.all([
    getMarketOverview(deps, { cwd }),
    Promise.resolve(listPackages(cwd, agentDir)),
    listInstalledSkillItems(dataDir, agentDir, cwd),
    listInstalledMcpItems(deps)
  ])

  const installedPiSources = new Set(installedPi.entries.map((e) => e.source))
  const installedPiNames = new Set(installedPi.entries.map((e) => canonicalPiPackageName(e.source)))
  const installedSkillNames = new Set(installedSkills.map((item) => canonicalSkillName(item.name)))
  const isPiInstalled = (source: string): boolean =>
    installedPiSources.has(source) || installedPiNames.has(canonicalPiPackageName(source))

  const items: MarketItem[] = []
  const sources: MarketSourceStatus[] = []
  let totalNpm = 0
  const byDownloads = request.sort === 'downloads'
  const npmNames = new Map<string, string>()

  // 1. 直连来源智能识别（npm / GitHub 仓 / git / 本地目录 / 远程目录 JSON）
  if (detected.kind === 'npm-package') {
    const version = detected.source.slice(`npm:${detected.name}@`.length)
    const compat = assessPiPackageMeta({ name: detected.name, source: detected.source, version })
    items.push({
      id: `direct:npm:${detected.source}`,
      kind: 'pi-package',
      origin: 'npm-pi',
      trust: 'community',
      category: 'coding',
      name: detected.name,
      version,
      desc: pick(`直接安装 npm 包 ${detected.source}`, `Direct install npm package ${detected.source}`),
      url: `https://www.npmjs.com/package/${detected.name}`,
      npmUrl: `https://www.npmjs.com/package/${detected.name}`,
      tags: ['pi-package', 'direct'],
      compat,
      installed: installedPiSources.has(detected.source),
      actionTarget: { type: 'pi-package', source: detected.source }
    })
  } else if (detected.kind === 'git-source') {
    items.push({
      id: `direct:git:${detected.source}`,
      kind: 'pi-package',
      origin: 'git-repo',
      trust: 'community',
      category: 'coding',
      name: detected.source,
      version: '',
      desc: pick('直接从 Git 源安装 pi 插件包（装前将执行安全与兼容性检查）', 'Install pi package directly from Git source (security & compatibility checked)'),
      tags: ['git', 'pi-package'],
      compat: assessPiPackageMeta({ name: detected.source }),
      installed: installedPiSources.has(detected.source),
      actionTarget: { type: 'pi-package', source: detected.source }
    })
  } else if (detected.kind === 'github-repo') {
    // 探测该仓库里的 SKILL.md，同时也允许作为 pi 包安装
    const repoKey = `${detected.owner}/${detected.repo}`
    try {
      const ghSkills = await searchGithubSkills({
        query: '',
        repos: [repoKey],
        listAll: true,
        fetchImpl: deps.fetch,
        discoveredAt: new Date().toISOString()
      })
      for (const cand of ghSkills.candidates) {
        if (!cand.githubSkill) continue
        items.push({
          id: cand.candidateId,
          kind: 'skill',
          origin: 'github-skills',
          trust: 'community',
          category: 'productivity',
          name: cand.title,
          version: cand.commit?.slice(0, 7) ?? '',
          desc: cand.summary,
          publisher: detected.owner,
          url: cand.sourceUrls[0] ?? detected.url,
          tags: ['skill', repoKey],
          skillCount: 1,
          installed: installedSkillNames.has(cand.title.toLowerCase()),
          actionTarget: { type: 'github-skill', spec: cand.githubSkill }
        })
      }
      sources.push({ id: `github:${repoKey}`, label: repoKey, enabled: true, ok: true, count: ghSkills.candidates.length })
    } catch (error) {
      sources.push({ id: `github:${repoKey}`, label: repoKey, enabled: true, ok: false, count: 0, error: error instanceof Error ? error.message : String(error) })
    }
    items.push({
      id: `direct:github-pi:${repoKey}`,
      kind: 'pi-package',
      origin: 'git-repo',
      trust: 'community',
      category: 'coding',
      name: repoKey,
      version: '',
      desc: pick(`作为 pi 插件包从 GitHub 仓库 ${repoKey} 安装`, `Install ${repoKey} as a pi package from GitHub`),
      publisher: detected.owner,
      url: detected.url,
      tags: ['github', 'pi-package'],
      compat: assessPiPackageMeta({ name: detected.repo }),
      installed: installedPiSources.has(detected.gitSource),
      actionTarget: { type: 'pi-package', source: detected.gitSource }
    })
  } else if (detected.kind === 'local-path') {
    const resolved = resolve(detected.path)
    const isDir = await stat(resolved).then((s) => s.isDirectory(), () => false)
    if (isDir) {
      items.push(...await probeLocalPluginDir(resolved, installedPiSources))
    }
  } else if (detected.kind === 'catalog-url') {
    const preview = await fetchCustomCatalog({ id: 'preview', label: new URL(detected.url).hostname, url: detected.url, enabled: true }, deps.fetch)
    items.push(...preview.items)
    sources.push({
      id: 'catalog-url',
      label: new URL(detected.url).hostname,
      enabled: true,
      ok: !preview.error,
      count: preview.items.length,
      ...(preview.error ? { error: preview.error } : {})
    })
  }

  // 2. 筛选官方与自定义目录
  const searchQuery = detected.kind === 'query' ? detected.query : ''
  const localCatalogHits = overview.items.filter((item) =>
    wantOrigin(item.origin) && wantKind(item.kind) && (!searchQuery || matchesFilter(item, searchQuery))
  )
  items.push(...localCatalogHits)
  // 自定义目录里可能是私有包名，不拿去公网查
  for (const item of localCatalogHits) {
    if (item.origin !== 'official') continue
    const target = item.actionTarget
    const name = target.type === 'codegraph' ? CODEGRAPH_PACKAGE
      : target.type === 'mcp' ? npmPackageOfCommand(target.spec.command, target.spec.args) : undefined
    if (name) npmNames.set(item.id, name)
  }

  // 3. 并发查询远程生态（空搜索时自动浏览热门列表，关键词搜索时精准检索）
  const browseMode = detected.kind === 'query' && searchQuery.length === 0
  if (browseMode || searchQuery.length >= 2) {
    const tasks: Array<Promise<void>> = []

    if (config.enableNpmPi && wantOrigin('npm-pi') && wantKind('pi-package')) {
      tasks.push((async () => {
        const res = await (byDownloads ? searchPiPackagesByDownloads : searchPiPackages)(searchQuery, request.offset ?? 0, deps.fetch)
        if (!res.ok) {
          sources.push({ id: 'npm-pi', label: 'npm pi-package', enabled: true, ok: false, count: 0, error: res.error })
          return
        }
        totalNpm = res.total
        const mapped: MarketItem[] = res.entries.map((pkg) => ({
          id: `npm:${pkg.name}`,
          kind: 'pi-package',
          origin: 'npm-pi',
          trust: 'community',
          category: 'coding',
          name: pkg.name,
          version: pkg.version,
          desc: pkg.description || pick('npm 社区 pi 插件包', 'Community pi package on npm'),
          publisher: pkg.publisher,
          url: pkg.homepage ?? pkg.npmUrl,
          npmUrl: pkg.npmUrl,
          tags: pkg.keywords ?? ['pi-package'],
          ...(pkg.downloads !== undefined ? { downloads: pkg.downloads } : {}),
          compat: installedNpmCompat(overview.installedItems, pkg.source, pkg.version) ??
            assessPiPackageMeta({ name: pkg.name, source: pkg.source, version: pkg.version, description: pkg.description, keywords: pkg.keywords }),
          installed: isPiInstalled(pkg.source),
          actionTarget: { type: 'pi-package', source: pkg.source }
        }))
        items.push(...mapped)
        sources.push({ id: 'npm-pi', label: 'npm pi-package', enabled: true, ok: true, count: mapped.length })
      })())
    }

    if (config.enableGithubSkills && config.githubSkillRepos.length > 0 && wantOrigin('github-skills') && wantKind('skill')) {
      tasks.push((async () => {
        try {
          const res = await searchGithubSkills({
            query: searchQuery,
            repos: config.githubSkillRepos,
            listAll: browseMode,
            fetchImpl: deps.fetch,
            discoveredAt: new Date().toISOString()
          })
          const curatedOwners = new Set(['anthropics', 'openai', 'vercel-labs', 'obra'])
          const mapped: MarketItem[] = res.candidates.slice(0, browseMode ? 60 : 80).flatMap((cand) => {
            if (!cand.githubSkill) return []
            return [{
              id: cand.candidateId,
              kind: 'skill',
              origin: 'github-skills',
              trust: curatedOwners.has(cand.githubSkill.owner.toLowerCase()) ? 'curated' : 'community',
              category: 'productivity',
              name: cand.title,
              version: cand.commit?.slice(0, 7) ?? '',
              desc: cand.summary,
              publisher: cand.publisher ?? cand.githubSkill.owner,
              url: cand.sourceUrls[0] ?? cand.repository,
              tags: ['skill', `${cand.githubSkill.owner}/${cand.githubSkill.repo}`],
              skillCount: 1,
              installed: installedSkillNames.has(canonicalSkillName(cand.title)),
              actionTarget: { type: 'github-skill', spec: cand.githubSkill }
            }]
          })
          items.push(...mapped)
          sources.push({
            id: 'github-skills',
            label: `GitHub Skills (${config.githubSkillRepos.length})`,
            enabled: true,
            ok: true,
            count: mapped.length,
            ...(res.errors.length ? { error: res.errors.join('；') } : {})
          })
        } catch (error) {
          sources.push({ id: 'github-skills', label: `GitHub Skills (${config.githubSkillRepos.length})`, enabled: true, ok: false, count: 0, error: error instanceof Error ? error.message : String(error) })
        }
      })())
    }

    if (config.enableMcpRegistry && wantOrigin('mcp-registry') && wantKind('mcp')) {
      tasks.push((async () => {
        try {
          const mcpCandidates = browseMode
            ? await browseMcpRegistry(deps.fetch)
            : filterRegistryCandidates(
                (await discoverCapabilities({
                  queryText: searchQuery,
                  timeoutMs: 12_000,
                  fetchImpl: deps.fetch,
                  skillRepos: [],
                  sources: ['mcp-registry']
                })).candidates.filter((c) => c.candidate.kind === 'mcp-server').map((c) => c.candidate),
                { browseMode: false }
              )

          const mapped: MarketItem[] = mcpCandidates.flatMap((candidate) => {
            const requiredEnv = candidate.localPackage?.requiredEnv
            const spec = candidate.remoteUrl
              ? { name: candidate.title.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 60), transport: 'http' as const, url: candidate.remoteUrl }
              : candidate.localPackage?.registryType === 'npm'
                ? {
                    name: candidate.title.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 60),
                    transport: 'stdio' as const,
                    command: 'npx',
                    args: ['-y', candidate.localPackage.version ? `${candidate.localPackage.identifier}@${candidate.localPackage.version}` : candidate.localPackage.identifier],
                    ...(requiredEnv ? { requiredEnv } : {})
                  }
                : null
            if (!spec) return []
            if (candidate.localPackage?.registryType === 'npm') npmNames.set(candidate.candidateId, candidate.localPackage.identifier)
            const matched = installedMcp.raw
              .filter((svc) => mcpMatchesSpec(svc, spec))
              .map((svc) => ({ id: svc.name, scope: svc.scope, enabled: svc.enabled, connection: svc.connection }))
            return [{
              id: candidate.candidateId,
              kind: 'mcp',
              origin: 'mcp-registry',
              trust: 'community',
              category: 'integration',
              name: candidate.title,
              version: candidate.version ?? '',
              desc: candidate.summary,
              publisher: candidate.publisher,
              url: candidate.repository ?? candidate.sourceUrls[0],
              tags: ['mcp', spec.transport],
              prerequisites: requiredEnv?.length ? [{ label: pick(`需配置环境变量：${requiredEnv.join(', ')}`, `Requires env: ${requiredEnv.join(', ')}`) }] : undefined,
              installed: matched.length > 0,
              ...(matched.length > 0 ? { matchedInstances: matched } : {}),
              actionTarget: { type: 'mcp', spec }
            }]
          })
          items.push(...mapped)
          sources.push({
            id: 'mcp-registry',
            label: 'MCP Registry',
            enabled: true,
            ok: true,
            count: mapped.length
          })
        } catch (error) {
          sources.push({ id: 'mcp-registry', label: 'MCP Registry', enabled: true, ok: false, count: 0, error: error instanceof Error ? error.message : String(error) })
        }
      })())
    }

    await Promise.all(tasks)
  }

  // 翻页只追加 pi 包，MCP 的下载量第一页已经查过
  if (byDownloads && !request.offset && npmNames.size > 0) {
    const counts = await npmMonthlyDownloads([...npmNames.values()], deps.fetch ?? fetch)
    for (const [index, item] of items.entries()) {
      const downloads = counts.get(npmNames.get(item.id) ?? '')
      if (downloads !== undefined) items[index] = { ...item, downloads }
    }
  }

  // 跨来源规范化去重 & 排序（官方 > 精选 > 社区；pi 包按兼容度从高到低排；按需隐藏 tui-only）
  const deduped = dedupeMarketItems(items).filter((item) => {
    if (request.hideTuiOnly && isTerminalOnly(item)) return false
    if (!wantKind(item.kind)) return false
    return true
  })

  const trustRank = { official: 0, curated: 1, community: 2 } as const
  deduped.sort((a, b) =>
    trustRank[a.trust] - trustRank[b.trust] ||
    a.name.localeCompare(b.name)
  )

  return {
    ok: true,
    query: rawQuery,
    detectedInput: detected,
    items: byDownloads ? rankByDownloads(deduped) : rankPiPackages(deduped),
    sources,
    totalNpm
  }
}

export async function inspectPiPackageBySource(source: string, cwd: string, agentDir = PI_AGENT_DIR): Promise<MarketActionResult> {
  const trimmed = String(source ?? '').trim()
  if (!trimmed) return { ok: false, error: pick('缺少包来源', 'Missing package source') }
  const userDir = packageDirOf(agentDir, trimmed, agentDir)
  const projectDir = cwd ? packageDirOf(agentDir, trimmed, join(cwd, '.pi')) : null
  const target = [userDir, projectDir, existsSync(trimmed) ? resolve(trimmed) : null].find((dir) => !!dir && existsSync(dir))
  if (!target) {
    return {
      ok: true,
      compat: assessPiPackageMeta({ name: trimmed.replace(/^npm:/, '') })
    }
  }
  const compat = await inspectPiPackageDir(target, trimmed)
  return { ok: true, path: target, compat }
}

export async function adaptPiPackageSetting(request: MarketAdaptPiRequest, agentDir = PI_AGENT_DIR): Promise<MarketActionResult> {
  const settingsPath = request.local && request.cwd
    ? join(request.cwd, '.pi', 'settings.json')
    : join(agentDir, 'settings.json')
  const res = await applyPiPackageFilter(settingsPath, request.filter)
  if (!res.ok) return { ok: false, error: res.error }
  return {
    ok: true,
    path: settingsPath,
    message: pick('已写入 pi 兼容适配配置，新会话生效。', 'Saved pi compatibility filter; takes effect in new sessions.')
  }
}

export async function installMarketGithubSkill(
  deps: MarketServiceDeps,
  request: MarketInstallSkillRequest
): Promise<MarketActionResult> {
  const dataDir = deps.dataDir ?? YAN_DIR
  const parsed = parseSkillRepo(`${request.owner}/${request.repo}`)
  if (!parsed) return { ok: false, error: pick('GitHub 仓库名无效', 'Invalid GitHub repository') }
  try {
    const files = await fetchGithubSkillFiles(
      { owner: parsed.owner, repo: parsed.repo, commit: request.commit, dir: request.dir, files: request.files },
      { fetchImpl: deps.fetch }
    )
    const { warnings } = reviewAcquiredSkill(files)
    const high = warnings.filter((item) => item.severity === 'high')
    if (high.length > 0) {
      return {
        ok: false,
        error: pick(
          `安全扫描发现 ${high.length} 项高危写法（${high[0].detail}），已拦截自动安装；如需审查请通过对话里的能力安装流程处理。`,
          `Security scan found ${high.length} high-risk finding(s) (${high[0].detail}); blocked automatic install.`
        )
      }
    }
    const skillMd = files.find((f) => f.path === 'SKILL.md')
    const meta = skillMd ? parseSkillFrontmatter(new TextDecoder().decode(skillMd.content)) : {}
    const installed = await installAcquiredSkill({
      root: dataDir,
      scope: 'user',
      name: request.name || meta.name || basename(request.dir) || parsed.repo,
      description: meta.description ?? '',
      files,
      source: {
        candidateId: `github:${parsed.owner}/${parsed.repo}/${request.dir || '.'}@${request.commit.slice(0, 12)}`,
        repository: `https://github.com/${parsed.owner}/${parsed.repo}`,
        commit: request.commit
      }
    })
    return {
      ok: true,
      path: installed.skillFile,
      message: pick(`已安装技能到 ${installed.dir}，新会话生效。`, `Installed skill to ${installed.dir}; takes effect in new sessions.`)
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function installMarketMcp(
  deps: MarketServiceDeps,
  request: MarketInstallMcpRequest
): Promise<MarketActionResult> {
  const name = String(request.name ?? '').trim()
  if (!name || !/^[A-Za-z0-9_-]{1,100}$/.test(name)) {
    return { ok: false, error: pick('MCP 服务名只允许字母、数字、_ 和 -', 'MCP server name may only contain letters, digits, _ and -') }
  }
  const snapshot = await deps.mcpSnapshot().catch(() => null)
  if (!snapshot) {
    return { ok: false, error: pick('无法读取当前 MCP 配置状态', 'Could not read current MCP settings snapshot') }
  }
  const scope = request.scope === 'project' ? 'project' : 'global'
  const config = request.config ?? (request.url ? { url: request.url } : { command: request.command ?? '', args: request.args ?? [] })
  const existingList = scope === 'project' ? snapshot.projectServices : snapshot.global
  const existing = existingList.find((svc) => svc.backend === 'native' && svc.name === name && !svc.inherited)
  const result = request.update && existing
    ? await deps.mcpChange({
        context: snapshot.context,
        revision: snapshot.revision,
        scope,
        action: 'update',
        key: existing.key,
        config
      })
    : await deps.mcpChange({
        context: snapshot.context,
        revision: snapshot.revision,
        scope,
        action: 'add',
        name,
        config
      })
  if (!result.ok) return { ok: false, error: result.error ?? pick('写入 MCP 配置失败', 'Failed to save MCP config') }
  await deps.reloadMcp?.().catch(() => undefined)
  return {
    ok: true,
    message: request.update && existing
      ? pick(`已更新 pi 原生 MCP 服务「${name}」，可立即重载当前会话生效。`, `Updated pi-native MCP server "${name}". Reload the session to apply immediately.`)
      : pick(`已保存到 pi 原生 mcp.json（「${name}」），可立即重载或新会话生效。`, `Saved "${name}" to pi-native mcp.json. Reload or open a new session to apply.`)
  }
}

export async function updateMarketSources(config: unknown, dataDir = YAN_DIR): Promise<MarketSourcesConfig> {
  return saveMarketSourcesConfig(config, dataDir)
}

function archivePathsFor(id: string, dataDir = YAN_DIR, agentDir = PI_AGENT_DIR): ArchivePluginPaths {
  const binDir = join(dataDir, 'bin')
  return {
    pluginDir: join(dataDir, 'plugins', id),
    skillsDir: join(dataDir, 'skills'),
    agentDir,
    runtime: nodeLauncherPath(binDir),
    tempDir: join(dataDir, 'tmp'),
    prepareRuntime: () => void ensureNodeLauncher({ execPath: process.execPath, binDir })
  }
}

export async function installMarketArchive(
  deps: MarketServiceDeps,
  spec: ArchivePluginSpec,
  enabledFeatures?: readonly string[]
): Promise<MarketActionResult> {
  const dataDir = deps.dataDir ?? YAN_DIR
  const agentDir = deps.agentDir ?? PI_AGENT_DIR
  const res = await installArchivePlugin(spec, archivePathsFor(spec.id, dataDir, agentDir), {
    fetch: deps.fetch,
    enabledFeatures
  })
  if (!res.ok) return { ok: false, error: res.error }
  await deps.reloadMcp?.().catch(() => undefined)
  return {
    ok: true,
    path: res.status?.pluginDir,
    message: pick(`已安装外置插件「${spec.id}」v${spec.version}，新会话生效。`, `Installed external plugin "${spec.id}" v${spec.version}; takes effect in new sessions.`)
  }
}

export async function removeMarketArchive(
  deps: MarketServiceDeps,
  spec: ArchivePluginSpec
): Promise<MarketActionResult> {
  const dataDir = deps.dataDir ?? YAN_DIR
  const agentDir = deps.agentDir ?? PI_AGENT_DIR
  const res = await removeArchivePlugin(spec, archivePathsFor(spec.id, dataDir, agentDir))
  if (!res.ok) return { ok: false, error: res.error }
  await deps.reloadMcp?.().catch(() => undefined)
  return {
    ok: true,
    message: pick(`已卸载外置插件「${spec.id}」。`, `Removed external plugin "${spec.id}".`)
  }
}

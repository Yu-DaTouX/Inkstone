import { readBoundedStream } from './net/response-body'
import type { CodegraphStatus, MarketPackage, MarketSearchResult, PluginExportResult } from '../shared/plugin-market'
import { buildNativeMcpDocument } from '../shared/mcp-native'
import { execFile, spawn } from 'node:child_process'
import { killProcessTree } from './git-service'
import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pick } from '../shared/ui-lang'
import { atomicWrite, nativeMcpTextFingerprint } from './mcp/config-write'

export const CODEGRAPH_MCP_NAME = 'codegraph'
export const CODEGRAPH_MCP_SERVER = { command: 'codegraph', args: ['serve', '--mcp'] }
export const CODEGRAPH_PACKAGE = '@colbymchenry/codegraph'
export const CODEGRAPH_INSTALL = `npm i -g ${CODEGRAPH_PACKAGE}`

export function commandOnPath(command: string): Promise<boolean> {
  return new Promise(done => {
    execFile(process.platform === 'win32' ? 'where' : 'which', [command], { windowsHide: true, timeout: 5000 },
      error => done(!error))
  })
}

export async function addCodegraphMcp(agentDir: string, installed: (command: string) => Promise<boolean> = commandOnPath): Promise<PluginExportResult> {
  if (!await installed(CODEGRAPH_MCP_SERVER.command)) return { ok: false, error: pick(`没有找到 codegraph 命令，先运行 ${CODEGRAPH_INSTALL}`, `codegraph command not found; run ${CODEGRAPH_INSTALL} first`) }
  const path = join(agentDir, 'mcp.json')
  let text: string | null = null
  try { text = await readFile(path, 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, error: String(error) } }
  let existing: unknown
  if (text !== null) {
    try { existing = JSON.parse(text) }
    catch { return { ok: false, error: pick(`${path} 不是合法 JSON，未改动`, `${path} is not valid JSON; left unchanged`) } }
  }
  const merged = buildNativeMcpDocument({ existing, name: CODEGRAPH_MCP_NAME, server: { ...CODEGRAPH_MCP_SERVER, args: [...CODEGRAPH_MCP_SERVER.args] } })
  if (!merged.ok) return merged.code === 'name_conflict' ? { ok: true, path, existed: true } : { ok: false, error: merged.reason }
  try {
    await atomicWrite(path, `${JSON.stringify(merged.document, null, 2)}\n`, nativeMcpTextFingerprint(text))
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  return { ok: true, path }
}

export async function codegraphStatus(
  agentDir: string,
  cwd: string,
  installed: (command: string) => Promise<boolean> = commandOnPath
): Promise<CodegraphStatus> {
  let configured = false
  try {
    const root = JSON.parse(await readFile(join(agentDir, 'mcp.json'), 'utf8')) as { mcpServers?: Record<string, { enabled?: unknown } | undefined> }
    const entry = root?.mcpServers?.[CODEGRAPH_MCP_NAME]
    configured = Boolean(entry) && entry?.enabled !== false
  } catch {
  }
  const project = cwd.trim() ? resolve(cwd) : ''
  return {
    cliInstalled: await installed(CODEGRAPH_MCP_SERVER.command),
    configured,
    ...(project ? { cwd: project, indexed: await stat(join(project, '.codegraph')).then((s) => s.isDirectory(), () => false) } : {})
  }
}

export async function indexCodegraphProject(cwd: string): Promise<{ ok: boolean; error?: string; log?: string }> {
  const project = cwd.trim() ? resolve(cwd) : ''
  if (!project || !(await stat(project).then((s) => s.isDirectory(), () => false))) return { ok: false, error: pick('项目目录不存在', 'Project folder does not exist') }
  if (!await commandOnPath(CODEGRAPH_MCP_SERVER.command)) return { ok: false, error: pick(`没有找到 codegraph 命令，先运行 ${CODEGRAPH_INSTALL}`, `codegraph command not found; run ${CODEGRAPH_INSTALL} first`) }
  return new Promise((done) => {
    let log = ''
    const keep = (chunk: Buffer): void => { log = (log + chunk.toString('utf8')).slice(-4000) }
    const child = spawn(CODEGRAPH_MCP_SERVER.command, ['init', '--yes', '.'], {
      cwd: project,
      shell: process.platform === 'win32',
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1' }
    })
    const timer = setTimeout(() => killProcessTree(child), 15 * 60_000)
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    child.on('error', (error) => { clearTimeout(timer); done({ ok: false, error: error.message, log }) })
    child.on('close', (code) => {
      clearTimeout(timer)
      const tail = log.trim().split('\n').slice(-8).join('\n')
      done(code === 0 ? { ok: true, log: tail } : { ok: false, error: pick(`codegraph init 退出码 ${code ?? '?'}`, `codegraph init exit code ${code ?? '?'}`), log: tail })
    })
  })
}

export const HERMES_PLUGIN_FILES = ['plugin.yaml', '__init__.py', 'client.py', 'approvals.py', 'connect.py']

export async function exportHermesPlugin(source: string, parent: string): Promise<string> {
  const target = join(parent, 'inkstone')
  try { await mkdir(target) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(pick('目标目录已有 inkstone，请选择其他目录，避免覆盖现有插件', 'The target folder already has inkstone; choose another folder to avoid overwriting the plugin'))
    throw error
  }
  try {
    for (const file of HERMES_PLUGIN_FILES) await copyFile(join(source, file), join(target, file))
    return target
  } catch (error) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

function httpsLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 500) return undefined
  try {
    const url = new URL(value.replace(/^git\+/, '').replace(/\.git$/, ''))
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined
  } catch { return undefined }
}

const cache = new Map<string, { expires: number; result: MarketSearchResult }>()
const NAME = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/

async function fetchPiPackagePage(text: string, from: number, size: number, request: typeof fetch): Promise<{ entries: MarketPackage[]; total: number }> {
  const url = new URL('https://registry.npmjs.org/-/v1/search')
  url.searchParams.set('text', `keywords:pi-package ${text}`)
  url.searchParams.set('size', String(size))
  url.searchParams.set('from', String(from))
  const response = await request(url, { signal: AbortSignal.timeout(12000), redirect: 'error' })
  if (!response.ok) throw new Error(`npm HTTP ${response.status}`)
  if (!response.body) throw new Error('Empty catalog response')
  const bytes = await readBoundedStream(response.body, 1024 * 1024)
  if (!bytes) throw new Error('Catalog response too large')
  const body = JSON.parse(bytes.toString('utf8'))
  if (!Array.isArray(body.objects) || !Number.isFinite(body.total)) throw new Error('Invalid catalog response')
  const entries = body.objects.slice(0, size).flatMap((item: { package?: Record<string, unknown>; downloads?: { monthly?: unknown } }) => {
    const pkg = item?.package
    if (!pkg || typeof pkg.name !== 'string' || !NAME.test(pkg.name) || pkg.name.length > 214 ||
        !Array.isArray(pkg.keywords) || !pkg.keywords.includes('pi-package')) return []
    const publisher = pkg.publisher as { username?: unknown } | undefined
    const links = (pkg.links ?? {}) as { homepage?: unknown; repository?: unknown }
    const homepage = httpsLink(links.repository) ?? httpsLink(links.homepage)
    const keywords = pkg.keywords.filter((item): item is string => typeof item === 'string' && item.length <= 40).slice(0, 12)
    const downloads = item.downloads?.monthly
    return [{ name: pkg.name, source: `npm:${pkg.name}`, version: String(pkg.version ?? '').slice(0, 80),
      description: String(pkg.description ?? '').slice(0, 1000), publisher: String(publisher?.username ?? '').slice(0, 100),
      npmUrl: `https://www.npmjs.com/package/${pkg.name}`, ...(homepage ? { homepage } : {}), ...(keywords.length ? { keywords } : {}),
      ...(typeof downloads === 'number' && Number.isFinite(downloads) ? { downloads } : {}) }]
  })
  return { entries, total: Math.max(0, body.total) }
}

export async function searchPiPackages(query: string, offset = 0, request: typeof fetch = fetch): Promise<MarketSearchResult> {
  const text = query.trim().slice(0, 100)
  const from = Math.max(0, Math.min(10000, Math.floor(offset)))
  const key = `${text}:${from}`
  const hit = cache.get(key)
  if (request === fetch && hit && hit.expires > Date.now()) return hit.result
  try {
    const result = { ok: true, ...await fetchPiPackagePage(text, from, 24, request) }
    if (request === fetch) {
      if (cache.size >= 20) cache.delete(cache.keys().next().value!)
      cache.set(key, { result, expires: Date.now() + 300000 })
    }
    return result
  } catch (error) {
    return { ok: false, entries: [], total: 0, error: error instanceof Error ? error.message : String(error) }
  }
}

const RANK_PAGE = 250
const RANK_BLOCK = 1000
interface RankedBlock { entries: MarketPackage[]; total: number }
const rankedBlocks = new WeakMap<typeof fetch, Map<string, { expires: number; block: Promise<RankedBlock> }>>()

function rankedBlock(text: string, index: number, request: typeof fetch): Promise<RankedBlock> {
  let blocks = rankedBlocks.get(request)
  if (!blocks) rankedBlocks.set(request, blocks = new Map())
  const key = `${text}:${index}`
  const hit = blocks.get(key)
  if (hit && hit.expires > Date.now()) return hit.block
  const load = async (): Promise<RankedBlock> => {
    const start = index * RANK_BLOCK
    const pages = await Promise.allSettled(Array.from({ length: RANK_BLOCK / RANK_PAGE }, (_, page) => fetchPiPackagePage(text, start + page * RANK_PAGE, RANK_PAGE, request)))
    const first = pages[0]!
    if (first.status === 'rejected') throw first.reason
    // 后面几页缺了也先给结果，但不留缓存，下次重取
    if (pages.some((page) => page.status === 'rejected')) blocks.delete(key)
    const entries = pages.flatMap((page) => page.status === 'fulfilled' ? page.value.entries : [])
    return { entries: entries.sort((a, b) => (b.downloads ?? -1) - (a.downloads ?? -1)), total: first.value.total }
  }
  const block = load()
  if (blocks.size >= 20) blocks.delete(blocks.keys().next().value!)
  blocks.set(key, { block, expires: Date.now() + 300000 })
  block.catch(() => blocks.delete(key))
  return block
}

/** npm 不支持按下载量排，它的相关度顺序又大致跟着下载量走：每次取 1000 条排好再分页。 */
export async function searchPiPackagesByDownloads(query: string, offset = 0, request: typeof fetch = fetch): Promise<MarketSearchResult> {
  const text = query.trim().slice(0, 100)
  const from = Math.max(0, Math.min(10000, Math.floor(offset)))
  try {
    const terms = text.toLowerCase().split(/\s+/).filter(Boolean)
    if (terms.length) {
      // npm 对关键词只打分不过滤，直接按下载量排会让热门但无关的包占满前排
      const block = await rankedBlock(text, 0, request)
      const matched = block.entries.filter((entry) => {
        const haystack = [entry.name, entry.description, entry.publisher, ...(entry.keywords ?? [])].join(' ').toLowerCase()
        return terms.every((term) => haystack.includes(term))
      })
      if (!matched.length) return await searchPiPackages(query, offset, request)
      return { ok: true, entries: matched.slice(from, from + 24), total: matched.length }
    }
    const seen = new Map<string, MarketPackage>()
    let total = 0
    // 目录会过滤无效包且跨页去重，不能拿原始偏移量当作已填满的条数。
    for (let index = 0; index * RANK_BLOCK <= 10000 && seen.size < from + 24; index++) {
      const block = await rankedBlock(text, index, request)
      if (index === 0) total = block.total
      for (const entry of block.entries) if (!seen.has(entry.name)) seen.set(entry.name, entry)
      if ((index + 1) * RANK_BLOCK >= total) {
        total = seen.size
        break
      }
    }
    return { ok: true, entries: [...seen.values()].slice(from, from + 24), total }
  } catch (error) {
    return { ok: false, entries: [], total: 0, error: error instanceof Error ? error.message : String(error) }
  }
}

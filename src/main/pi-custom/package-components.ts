import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { modifyPiSettings, withPiSettingsLock } from '../native-compaction-line'
import { packageDirOf } from '../packages'
import { PI_AGENT_DIR } from '../paths'
import { pick } from '../../shared/ui-lang'
import type {
  PiCustomActionResult,
  PiPackageComponentItem,
  PiPackageComponentsView,
  PiSavePackageComponentsRequest
} from '../../shared/pi-custom'

type ComponentCategory = PiPackageComponentItem['category']
const CATEGORIES: readonly ComponentCategory[] = ['extensions', 'skills', 'prompts', 'themes']

function normRel(p: string): string {
  return p.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
}

function sourceOfEntry(entry: unknown): string | null {
  if (typeof entry === 'string') return entry.trim() || null
  if (entry && typeof entry === 'object' && typeof (entry as { source?: unknown }).source === 'string') {
    return ((entry as { source: string }).source).trim() || null
  }
  return null
}

const isOverride = (entry: string): boolean => /^[!+-]/.test(entry)

function matchPattern(relPath: string, pattern: string): boolean {
  const cleanPat = normRel(pattern)
  const cleanPath = normRel(relPath)
  if (cleanPath === cleanPat) return true
  if (cleanPat.includes('*')) {
    const escaped = cleanPat.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
    const re = new RegExp(`^${escaped}$`)
    return re.test(cleanPath) || re.test(basename(cleanPath))
  }
  if (basename(cleanPath) === cleanPat) return true
  // 目录前缀匹配（例如 "skills/foo" 匹配 "skills/foo/SKILL.md"）
  return cleanPath.startsWith(`${cleanPat}/`)
}

/** 与 pi 同序：普通项为包含，`!` 排除，`+` 强制启用，`-` 强制停用。 */
export function isComponentEnabledByFilter(relPath: string, filterList: unknown, autoload = true): boolean {
  if (!Array.isArray(filterList)) return autoload
  const entries = filterList.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((s) => s.trim())
  if (entries.length === 0) return false
  const hit = (prefix: string): boolean => entries.some((s) => s.startsWith(prefix) && matchPattern(relPath, s.slice(1)))
  const includes = entries.filter((s) => !isOverride(s))
  let enabled = includes.length === 0 ? autoload : includes.some((pat) => matchPattern(relPath, pat))
  if (hit('!')) enabled = false
  if (hit('+')) enabled = true
  if (hit('-')) enabled = false
  return enabled
}

const COMPONENT_FILE: Record<ComponentCategory, (name: string) => boolean> = {
  extensions: (name) => /\.[tj]s$/.test(name),
  skills: (name) => name === 'SKILL.md',
  prompts: (name) => name.endsWith('.md'),
  themes: (name) => name.endsWith('.json')
}

async function scanFiles(root: string, subDir: string, match: (name: string) => boolean, maxDepth = 5): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > maxDepth || out.length >= 120) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full, depth + 1)
      else if (entry.isFile() && match(entry.name)) out.push(normRel(relative(root, full)))
    }
  }
  await walk(join(root, subDir), 0)
  return out.sort()
}

async function readPiManifest(dir: string): Promise<Record<string, unknown> | null> {
  try {
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { pi?: unknown }
    return pkg?.pi && typeof pkg.pi === 'object' ? pkg.pi as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** 扩展目录只认入口文件：清单声明、index.ts/js，否则取直属的 .ts/.js 与含入口的子目录。 */
async function extensionEntries(root: string, relDir: string, nested = false): Promise<string[]> {
  const dir = join(root, relDir)
  const declared = relDir ? (await readPiManifest(dir))?.extensions : undefined
  if (Array.isArray(declared)) {
    const files = declared.filter((item): item is string => typeof item === 'string' && existsSync(join(dir, item)))
    if (files.length > 0) return files.map((item) => normRel(relative(root, join(dir, item))))
  }
  for (const name of ['index.ts', 'index.js']) if (existsSync(join(dir, name))) return [normRel(relative(root, join(dir, name)))]
  if (nested) return []
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const found = await Promise.all(entries.filter((entry) => !entry.name.startsWith('.') && entry.name !== 'node_modules').map(async (entry) => {
    const rel = normRel(relative(root, join(dir, entry.name)))
    if (entry.isDirectory()) return extensionEntries(root, rel, true)
    return COMPONENT_FILE.extensions(entry.name) ? [rel] : []
  }))
  return found.flat().sort()
}

async function componentsAt(root: string, category: ComponentCategory, rel: string): Promise<string[]> {
  const info = await stat(join(root, rel)).catch(() => null)
  if (!info) return []
  if (info.isFile()) return [rel]
  return category === 'extensions' ? extensionEntries(root, rel) : scanFiles(root, rel, COMPONENT_FILE[category])
}

async function discoverPackageComponents(packageDir: string): Promise<Array<{ category: ComponentCategory; path: string; name: string }>> {
  const manifest = await readPiManifest(packageDir)
  const hasResources = !!manifest && CATEGORIES.some((cat) => manifest[cat] !== undefined)
  const lists = await Promise.all(CATEGORIES.map(async (category) => {
    // 清单声明过任一资源时，pi 只加载清单列出的，不再扫描约定目录
    const declared = hasResources ? manifest[category] : [category]
    if (!Array.isArray(declared)) return []
    const entries = declared.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    const overrides = entries.filter(isOverride)
    const paths = (await Promise.all(entries.filter((entry) => !isOverride(entry)).map(async (entry) => {
      const rel = normRel(entry)
      if (!rel.includes('*')) return componentsAt(packageDir, category, rel)
      return (await scanFiles(packageDir, '', COMPONENT_FILE[category])).filter((path) => matchPattern(path, rel))
    }))).flat()
    return [...new Set(paths)]
      .filter((path) => overrides.length === 0 || isComponentEnabledByFilter(path, overrides))
      .map((path) => ({
        category,
        path,
        name: category === 'skills' && path.endsWith('/SKILL.md') ? basename(path.slice(0, -'/SKILL.md'.length)) : basename(path)
      }))
  }))
  return lists.flat()
}

export async function readPiPackageSettingsEntry(settingsPath: string, source: string): Promise<{
  found: boolean
  entry: unknown
  filtered: boolean
}> {
  try {
    const doc = JSON.parse(await readFile(settingsPath, 'utf8')) as { packages?: unknown[] }
    const list = Array.isArray(doc?.packages) ? doc.packages : []
    const hit = list.find((item) => sourceOfEntry(item) === source.trim())
    if (hit === undefined) return { found: false, entry: undefined, filtered: false }
    const filtered = typeof hit === 'object' && hit !== null && CATEGORIES.some((cat) => (hit as Record<string, unknown>)[cat] !== undefined)
    return { found: true, entry: hit, filtered }
  } catch {
    return { found: false, entry: undefined, filtered: false }
  }
}

export async function listPiPackageComponents(
  source: string,
  scope: 'user' | 'project',
  cwd = '',
  agentDir = PI_AGENT_DIR
): Promise<PiPackageComponentsView> {
  const cleanSource = source.trim()
  const settingsDir = scope === 'project' && cwd ? join(cwd, '.pi') : agentDir
  const settingsPath = join(settingsDir, 'settings.json')
  const packageDir = packageDirOf(agentDir, cleanSource, settingsDir)
  if (!packageDir || !existsSync(packageDir)) {
    return {
      ok: false,
      source: cleanSource,
      scope,
      settingsPath,
      packageDir,
      filtered: false,
      items: [],
      error: pick('未找到已安装的包目录，请确认包已安装。', 'Installed package directory not found.')
    }
  }
  const { entry, filtered } = await readPiPackageSettingsEntry(settingsPath, cleanSource)
  const filterObj = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {}
  const discovered = await discoverPackageComponents(packageDir)
  const items: PiPackageComponentItem[] = discovered.map((comp) => ({
    ...comp,
    enabled: isComponentEnabledByFilter(comp.path, filterObj[comp.category], filterObj.autoload !== false)
  }))
  return {
    ok: true,
    source: cleanSource,
    scope,
    settingsPath,
    packageDir,
    filtered,
    items
  }
}

export async function savePiPackageComponents(
  request: PiSavePackageComponentsRequest,
  agentDir = PI_AGENT_DIR
): Promise<PiCustomActionResult> {
  const targetSource = String(request.source ?? '').trim()
  if (!targetSource) return { ok: false, error: pick('缺少包来源', 'Missing package source') }
  const settingsDir = request.scope === 'project' && request.cwd ? join(request.cwd, '.pi') : agentDir
  const settingsPath = join(settingsDir, 'settings.json')

  try {
    const error = await withPiSettingsLock(() => modifyPiSettings<string | null>(settingsPath, (doc) => {
      if (!doc) return { result: pick(`${settingsPath} 不是有效的 JSON 对象`, `${settingsPath} is not a valid JSON object`) }
      const list = Array.isArray(doc.packages) ? [...doc.packages] : []
      const idx = list.findIndex((entry) => sourceOfEntry(entry) === targetSource)
      if (idx < 0) return { result: pick(`在 ${settingsPath} 中未找到包「${targetSource}」`, `Package "${targetSource}" not found in ${settingsPath}`) }
      // 界面给出的是最终勾选状态，所以丢掉旧的过滤与 autoload，只保留其他未知字段
      const { extensions: _e, skills: _s, prompts: _p, themes: _t, autoload: _a, ...rest } =
        (list[idx] && typeof list[idx] === 'object' ? list[idx] : {}) as Record<string, unknown>
      const next: Record<string, unknown> = { ...rest, source: targetSource }
      if (!request.collapseToString) {
        for (const cat of CATEGORIES) {
          const vals = request.filter[cat]
          if (vals === undefined) continue
          next[cat] = vals
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0 && !v.includes('\0'))
            .map((v) => v.trim())
        }
      }
      list[idx] = Object.keys(next).length === 1 ? targetSource : next
      return { next: { ...doc, packages: list }, result: null }
    }))
    if (error) return { ok: false, error }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  return {
    ok: true,
    path: settingsPath,
    message: pick('已保存，新会话或重载后生效', 'Saved. Applies to new sessions or after reload')
  }
}

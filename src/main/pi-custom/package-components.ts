import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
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
const CODE_EXT = /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/i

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

function matchPattern(relPath: string, pattern: string): boolean {
  const cleanPat = normRel(pattern.replace(/^!/, ''))
  const cleanPath = normRel(relPath)
  if (cleanPath === cleanPat) return true
  if (cleanPat.includes('*')) {
    const escaped = cleanPat.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
    return new RegExp(`^${escaped}$`).test(cleanPath)
  }
  // 目录前缀匹配（例如 "skills/foo" 匹配 "skills/foo/SKILL.md"）
  return cleanPath.startsWith(`${cleanPat}/`)
}

export function isComponentEnabledByFilter(relPath: string, filterList: unknown): boolean {
  if (filterList === undefined) return true
  if (!Array.isArray(filterList)) return true
  if (filterList.length === 0) return false
  const strs = filterList.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((s) => s.trim())
  const includes = strs.filter((s) => !s.startsWith('!'))
  const excludes = strs.filter((s) => s.startsWith('!'))
  let enabled = includes.length === 0 ? true : includes.some((pat) => matchPattern(relPath, pat))
  if (enabled && excludes.some((pat) => matchPattern(relPath, pat))) enabled = false
  return enabled
}

async function scanDirFiles(root: string, subDir: string, predicate: (name: string, rel: string) => boolean, maxDepth = 4): Promise<string[]> {
  const base = join(root, subDir)
  if (!existsSync(base)) return []
  const out: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > maxDepth || out.length >= 120) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = join(dir, entry.name)
      const rel = normRel(relative(root, full))
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
      } else if (entry.isFile() && predicate(entry.name, rel)) {
        out.push(rel)
      }
    }
  }
  await walk(base, 0)
  return out.sort()
}

async function discoverPackageComponents(packageDir: string): Promise<Array<{ category: ComponentCategory; path: string; name: string }>> {
  const discovered: Array<{ category: ComponentCategory; path: string; name: string }> = []
  const seen = new Set<string>()
  const push = (category: ComponentCategory, relPath: string): void => {
    const clean = normRel(relPath)
    const key = `${category}:${clean}`
    if (!clean || seen.has(key)) return
    seen.add(key)
    const label = category === 'skills' && clean.endsWith('/SKILL.md')
      ? basename(clean.slice(0, -'/SKILL.md'.length))
      : basename(clean)
    discovered.push({ category, path: clean, name: label || clean })
  }

  // 1. 优先读取 package.json 里的 pi 清单声明
  try {
    const pkg = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8')) as { pi?: Record<string, unknown> }
    const pi = pkg?.pi && typeof pkg.pi === 'object' ? pkg.pi : null
    if (pi) {
      for (const cat of CATEGORIES) {
        const list = pi[cat]
        if (!Array.isArray(list)) continue
        for (const entry of list) {
          if (typeof entry !== 'string' || !entry.trim()) continue
          const rel = normRel(entry)
          const abs = join(packageDir, rel)
          if (existsSync(abs)) {
            if (cat === 'skills' && existsSync(join(abs, 'SKILL.md'))) {
              push(cat, `${rel}/SKILL.md`)
            } else {
              push(cat, rel)
            }
          } else {
            push(cat, rel)
          }
        }
      }
    }
  } catch {}

  // 2. 补充扫描 pi 约定的标准目录
  for (const rel of await scanDirFiles(packageDir, 'extensions', (name) => CODE_EXT.test(name), 3)) {
    push('extensions', rel)
  }
  for (const rel of await scanDirFiles(packageDir, 'skills', (name) => name === 'SKILL.md', 4)) {
    push('skills', rel)
  }
  for (const rel of await scanDirFiles(packageDir, 'prompts', (name) => name.endsWith('.md'), 3)) {
    push('prompts', rel)
  }
  for (const rel of await scanDirFiles(packageDir, 'themes', (name) => name.endsWith('.json'), 2)) {
    push('themes', rel)
  }
  return discovered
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
    enabled: isComponentEnabledByFilter(comp.path, filterObj[comp.category])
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

  let doc: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(await readFile(settingsPath, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: pick(`${settingsPath} 顶层必须是 JSON 对象`, `${settingsPath} must be a JSON object`) }
    }
    doc = parsed as Record<string, unknown>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  const list = Array.isArray(doc.packages) ? [...doc.packages] : []
  const idx = list.findIndex((entry) => sourceOfEntry(entry) === targetSource)
  if (idx < 0) {
    return { ok: false, error: pick(`在 ${settingsPath} 中未找到包「${targetSource}」`, `Package "${targetSource}" not found in ${settingsPath}`) }
  }

  if (request.collapseToString) {
    list[idx] = targetSource
  } else {
    const next: Record<string, unknown> = { source: targetSource }
    for (const cat of CATEGORIES) {
      const vals = request.filter[cat]
      if (vals !== undefined) {
        next[cat] = vals
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0 && !v.includes('\0'))
          .map((v) => v.trim())
          .slice(0, 128)
      }
    }
    list[idx] = next
  }

  await atomicWriteFile(settingsPath, `${JSON.stringify({ ...doc, packages: list }, null, 2)}\n`)
  return {
    ok: true,
    path: settingsPath,
    message: pick('已更新 pi 包组件裁剪配置（写入 settings.json），新会话或重载后生效。', 'Saved pi package component filter to settings.json.')
  }
}

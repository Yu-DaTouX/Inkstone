import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
import {
  analyzePiPackageCompat,
  type PiAdaptFilter,
  type PiCompatReport,
  type PiPackageSourceFile
} from '../../shared/pi-package-compat'
import { pick } from '../../shared/ui-lang'

const MAX_FILES = 160
const MAX_FILE_BYTES = 512 * 1024
const CODE_FILE = /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/i

async function collectPackageFiles(packageDir: string): Promise<PiPackageSourceFile[]> {
  const files: PiPackageSourceFile[] = []
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6 || files.length >= MAX_FILES) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (files.length >= MAX_FILES) break
      if (entry.isSymbolicLink() || entry.name === 'node_modules' || entry.name === '.git' || entry.name.startsWith('.')) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await visit(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const rel = relative(packageDir, full).replaceAll('\\', '/')
      if (!CODE_FILE.test(entry.name) && !rel.endsWith('SKILL.md')) continue
      const info = await lstat(full).catch(() => null)
      if (!info || info.size > MAX_FILE_BYTES) continue
      const content = await readFile(full, 'utf8').catch(() => null)
      if (content !== null) files.push({ path: rel, content })
    }
  }
  await visit(packageDir, 0)
  return files
}

export async function inspectPiPackageDir(
  packageDir: string,
  source: string,
  platform: NodeJS.Platform = process.platform
): Promise<PiCompatReport> {
  let manifest: Record<string, unknown> | null = null
  try {
    const parsed = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8')) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      manifest = parsed as Record<string, unknown>
    }
  } catch {
    manifest = null
  }
  const files = await collectPackageFiles(packageDir)
  return analyzePiPackageCompat({ source, manifest, files, platform })
}

function sourceOfEntry(entry: unknown): string | null {
  if (typeof entry === 'string') return entry.trim() || null
  if (entry && typeof entry === 'object' && typeof (entry as { source?: unknown }).source === 'string') {
    return ((entry as { source: string }).source).trim() || null
  }
  return null
}

function sanitizeFilterList(list: readonly string[] | undefined): string[] | undefined {
  if (list === undefined) return undefined
  return list
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0 && item.length <= 240 && !item.includes('\0'))
    .map((item) => item.trim())
    .slice(0, 128)
}

export async function applyPiPackageFilter(settingsPath: string, filter: PiAdaptFilter): Promise<{ ok: boolean; error?: string }> {
  const targetSource = String(filter.source ?? '').trim()
  if (!targetSource) return { ok: false, error: pick('缺少包来源', 'Missing package source') }

  let doc: Record<string, unknown> = {}
  try {
    const raw = await readFile(settingsPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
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
  const index = list.findIndex((entry) => sourceOfEntry(entry) === targetSource)
  if (index < 0) {
    return { ok: false, error: pick(`在 ${settingsPath} 里未找到包「${targetSource}」`, `Package "${targetSource}" was not found in ${settingsPath}`) }
  }

  const nextEntry: Record<string, unknown> = { source: targetSource }
  const extensions = sanitizeFilterList(filter.extensions)
  const skills = sanitizeFilterList(filter.skills)
  const prompts = sanitizeFilterList(filter.prompts)
  const themes = sanitizeFilterList(filter.themes)
  if (extensions !== undefined) nextEntry.extensions = extensions
  if (skills !== undefined) nextEntry.skills = skills
  if (prompts !== undefined) nextEntry.prompts = prompts
  if (themes !== undefined) nextEntry.themes = themes

  list[index] = nextEntry
  await atomicWriteFile(settingsPath, `${JSON.stringify({ ...doc, packages: list }, null, 2)}\n`)
  return { ok: true }
}

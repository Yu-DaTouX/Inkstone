import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { mkdir, readFile, stat, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
import { PI_AGENT_DIR } from '../paths'
import { pick } from '../../shared/ui-lang'
import type { PiCustomActionResult, PiInheritedInstructionView, PiInstructionLayerView, PiInstructionSlotId } from '../../shared/pi-custom'

const MAX_BYTES = 128 * 1024

// 与 pi resource-loader 的候选顺序一致：同一目录只取第一个存在的文件
const CONTEXT_FILES = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD'] as const

interface SlotDef {
  id: PiInstructionSlotId
  scope: 'global' | 'project'
  kind: 'system' | 'append' | 'agents'
}

const SLOTS: readonly SlotDef[] = [
  { id: 'global-agents', scope: 'global', kind: 'agents' },
  { id: 'project-agents', scope: 'project', kind: 'agents' },
  { id: 'global-system', scope: 'global', kind: 'system' },
  { id: 'project-system', scope: 'project', kind: 'system' },
  { id: 'global-append', scope: 'global', kind: 'append' },
  { id: 'project-append', scope: 'project', kind: 'append' }
]

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function contextFileIn(dir: string): string | null {
  for (const name of CONTEXT_FILES) {
    const path = join(dir, name)
    if (isFile(path)) return path
  }
  return null
}

function realPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return resolve(path)
  }
}

function pathKey(path: string): string {
  const real = realPath(path)
  return process.platform === 'win32' ? real.toLowerCase() : real
}

/** 嵌套在主仓库里的 linked worktree 自带一份指令时，pi 会跳过主仓库根目录的同名文件。 */
function shadowedContextFile(cwd: string): string | null {
  let root = cwd
  while (!existsSync(join(root, '.git'))) {
    const parent = dirname(root)
    if (parent === root) return null
    root = parent
  }
  try {
    const marker = join(root, '.git')
    if (!statSync(marker).isFile()) return null
    const gitDir = /^gitdir:\s*(.+)$/m.exec(readFileSync(marker, 'utf8'))?.[1]?.trim()
    if (!gitDir) return null
    const absolute = resolve(root, gitDir)
    const commonFile = join(absolute, 'commondir')
    if (!existsSync(commonFile)) return null
    const commonDir = resolve(absolute, readFileSync(commonFile, 'utf8').trim())
    const mainRoot = dirname(commonDir)
    if (pathKey(join(mainRoot, '.git')) !== pathKey(commonDir)) return null
    const inside = relative(realPath(mainRoot), realPath(root))
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) return null
    const own = contextFileIn(root)
    return own ? join(mainRoot, basename(own)) : null
  } catch {
    return null
  }
}

function inheritedContextFiles(cwd: string, agentDir: string): string[] {
  if (!cwd) return []
  const start = resolve(cwd)
  const shadowed = shadowedContextFile(start)
  const shadowedKey = shadowed ? pathKey(shadowed) : null
  const seen = new Set<string>()
  for (const own of [contextFileIn(agentDir), contextFileIn(start)]) if (own) seen.add(pathKey(own))
  const out: string[] = []
  for (let dir = dirname(start), previous = start; dir !== previous; previous = dir, dir = dirname(dir)) {
    const path = contextFileIn(dir)
    if (!path) continue
    const key = pathKey(path)
    if (key === shadowedKey || seen.has(key)) continue
    seen.add(key)
    out.unshift(path)
  }
  return out
}

export function resolveInstructionPath(id: PiInstructionSlotId, cwd = '', agentDir = PI_AGENT_DIR): string | null {
  const slot = SLOTS.find((s) => s.id === id)
  if (!slot) throw new Error(pick('未知的指令层标识', 'Unknown instruction layer slot'))
  const project = cwd.trim()
  if (slot.scope === 'project' && !project) return null
  const root = slot.scope === 'global' ? agentDir : resolve(project)
  if (slot.kind === 'agents') return contextFileIn(root) ?? join(root, 'AGENTS.md')
  const dir = slot.scope === 'global' ? root : join(root, '.pi')
  return join(dir, slot.kind === 'system' ? 'SYSTEM.md' : 'APPEND_SYSTEM.md')
}

async function describe(path: string): Promise<{ exists: boolean; sizeBytes: number; preview: string }> {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return { exists: false, sizeBytes: 0, preview: '' }
  const text = await readFile(path, 'utf8').catch(() => '')
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const first = lines.map((line) => line.replace(/^#+\s*/, '').trim()).find(Boolean) ?? ''
  return { exists: true, sizeBytes: info.size, preview: first.slice(0, 140) }
}

export async function listInstructionLayers(cwd = '', agentDir = PI_AGENT_DIR, projectTrusted = true): Promise<PiInstructionLayerView[]> {
  const found = await Promise.all(SLOTS.map(async (slot) => {
    const path = resolveInstructionPath(slot.id, cwd, agentDir)
    return path ? { ...slot, path, fileName: basename(path), ...(await describe(path)) } : null
  }))
  const layers = found.filter((layer) => layer !== null)
  return layers.map((layer) => {
    if (layer.kind === 'agents') return { ...layer, effective: layer.exists }
    // SYSTEM / APPEND_SYSTEM 只取一份：受信任项目里的文件取代全局文件，不叠加
    const projectWins = projectTrusted && layers.some((other) => other.scope === 'project' && other.kind === layer.kind && other.exists)
    return { ...layer, effective: layer.exists && (layer.scope === 'project' ? projectTrusted : !projectWins) }
  })
}

export async function listInheritedInstructions(cwd = '', agentDir = PI_AGENT_DIR): Promise<PiInheritedInstructionView[]> {
  return Promise.all(inheritedContextFiles(cwd.trim(), agentDir).map(async (path) => {
    const { sizeBytes, preview } = await describe(path)
    return { path, sizeBytes, preview }
  }))
}

export async function readInstructionLayer(
  id: PiInstructionSlotId,
  cwd = '',
  agentDir = PI_AGENT_DIR
): Promise<{ ok: boolean; path?: string; content: string | null; error?: string }> {
  const path = resolveInstructionPath(id, cwd, agentDir)
  if (!path) return { ok: false, content: null, error: pick('当前没有打开项目目录', 'No active project folder') }
  try {
    const content = await readFile(path, 'utf8')
    return { ok: true, path, content }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, path, content: null }
    return { ok: false, path, content: null, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function saveInstructionLayer(
  id: PiInstructionSlotId,
  content: string,
  expectedOriginal: string | null,
  cwd = '',
  agentDir = PI_AGENT_DIR
): Promise<PiCustomActionResult> {
  const path = resolveInstructionPath(id, cwd, agentDir)
  if (!path) return { ok: false, error: pick('当前没有打开项目目录', 'No active project folder') }
  if (Buffer.byteLength(content, 'utf8') > MAX_BYTES) {
    return { ok: false, error: pick('指令内容超过 128 KB 上限', 'Instruction content exceeds 128 KB limit') }
  }
  let current: string | null = null
  try {
    current = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  if (current !== expectedOriginal) {
    return { ok: false, error: pick('文件已被其他程序改动，请重新打开后再保存', 'The file changed on disk; reopen before saving') }
  }

  try {
    if (!content.trim()) {
      if (current !== null) await unlink(path)
      return { ok: true, path, message: pick('已删除，新会话或重载后生效', 'Deleted. Applies to new sessions or after reload') }
    }
    await mkdir(dirname(path), { recursive: true })
    await atomicWriteFile(path, content.endsWith('\n') ? content : `${content}\n`)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  return { ok: true, path, message: pick('已保存，新会话或重载后生效', 'Saved. Applies to new sessions or after reload') }
}

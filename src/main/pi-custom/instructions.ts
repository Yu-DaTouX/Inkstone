import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
import { PI_AGENT_DIR } from '../paths'
import { pick } from '../../shared/ui-lang'
import type { PiCustomActionResult, PiInstructionLayerView, PiInstructionSlotId } from '../../shared/pi-custom'

const MAX_BYTES = 128 * 1024

interface SlotDef {
  id: PiInstructionSlotId
  scope: 'global' | 'project'
  kind: 'system' | 'append' | 'agents'
  fileName: string
  overridesBase?: boolean
  resolvePath: (agentDir: string, cwd: string) => string | null
}

const SLOTS: readonly SlotDef[] = [
  {
    id: 'global-system',
    scope: 'global',
    kind: 'system',
    fileName: 'SYSTEM.md',
    overridesBase: true,
    resolvePath: (agentDir) => join(agentDir, 'SYSTEM.md')
  },
  {
    id: 'project-system',
    scope: 'project',
    kind: 'system',
    fileName: '.pi/SYSTEM.md',
    overridesBase: true,
    resolvePath: (_agentDir, cwd) => (cwd ? join(resolve(cwd), '.pi', 'SYSTEM.md') : null)
  },
  {
    id: 'global-append',
    scope: 'global',
    kind: 'append',
    fileName: 'APPEND_SYSTEM.md',
    resolvePath: (agentDir) => join(agentDir, 'APPEND_SYSTEM.md')
  },
  {
    id: 'project-append',
    scope: 'project',
    kind: 'append',
    fileName: '.pi/APPEND_SYSTEM.md',
    resolvePath: (_agentDir, cwd) => (cwd ? join(resolve(cwd), '.pi', 'APPEND_SYSTEM.md') : null)
  },
  {
    id: 'global-agents',
    scope: 'global',
    kind: 'agents',
    fileName: 'AGENTS.md',
    resolvePath: (agentDir) => join(agentDir, 'AGENTS.md')
  },
  {
    id: 'project-agents',
    scope: 'project',
    kind: 'agents',
    fileName: 'AGENTS.md',
    resolvePath: (_agentDir, cwd) => {
      if (!cwd) return null
      const root = resolve(cwd)
      const primary = join(root, 'AGENTS.md')
      if (existsSync(primary)) return primary
      const claude = join(root, 'CLAUDE.md')
      if (existsSync(claude)) return claude
      return primary
    }
  }
]

function slotDef(id: PiInstructionSlotId): SlotDef {
  const hit = SLOTS.find((s) => s.id === id)
  if (!hit) throw new Error(pick('未知的指令层标识', 'Unknown instruction layer slot'))
  return hit
}

export function resolveInstructionPath(id: PiInstructionSlotId, cwd = '', agentDir = PI_AGENT_DIR): string | null {
  return slotDef(id).resolvePath(agentDir, cwd.trim())
}

export async function listInstructionLayers(cwd = '', agentDir = PI_AGENT_DIR): Promise<PiInstructionLayerView[]> {
  const cleanCwd = cwd.trim()
  const out: PiInstructionLayerView[] = []
  for (const def of SLOTS) {
    const path = def.resolvePath(agentDir, cleanCwd)
    if (!path) continue
    const info = await stat(path).catch(() => null)
    const exists = Boolean(info?.isFile())
    let preview = ''
    if (exists) {
      const text = await readFile(path, 'utf8').catch(() => '')
      preview = text.replace(/\r\n/g, '\n').trim().split('\n').slice(0, 2).join(' · ').slice(0, 140)
    }
    out.push({
      id: def.id,
      scope: def.scope,
      kind: def.kind,
      fileName: def.id === 'project-agents' && path.endsWith('CLAUDE.md') ? 'CLAUDE.md' : def.fileName,
      path,
      exists,
      sizeBytes: exists ? (info?.size ?? 0) : 0,
      preview,
      ...(def.overridesBase ? { overridesBase: true } : {})
    })
  }
  return out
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

  const trimmed = content.trim()
  if (!trimmed) {
    if (current !== null) {
      await unlink(path).catch(() => undefined)
    }
    return { ok: true, path, message: pick('已清空并移除该指令文件，新会话生效。', 'Cleared and removed the instruction file; takes effect in new sessions.') }
  }

  await mkdir(dirname(path), { recursive: true })
  await atomicWriteFile(path, content.endsWith('\n') ? content : `${content}\n`)
  return { ok: true, path, message: pick('已保存到 pi 原生指令文件，新会话生效（也可立即重载）。', 'Saved to pi-native instruction file; takes effect in new sessions or after reload.') }
}

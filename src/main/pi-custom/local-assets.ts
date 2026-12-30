import { existsSync } from 'node:fs'
import { mkdir, readdir, rename } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
import { PI_AGENT_DIR } from '../paths'
import { pick } from '../../shared/ui-lang'
import type {
  PiCreateLocalAssetRequest,
  PiCustomActionResult,
  PiLocalExtensionView
} from '../../shared/pi-custom'

// pi 自动发现只认 .ts / .js，.mts、.cjs 等不会加载
const EXT_FILE_RE = /\.[tj]s$/
const DISABLED_EXT_RE = /\.[tj]s\.disabled$/i
const SAFE_SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
const SKILL_NAME = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/

function extDirOf(scope: 'global' | 'project', cwd: string, agentDir: string): string | null {
  if (scope === 'global') return join(agentDir, 'extensions')
  return cwd.trim() ? join(resolve(cwd), '.pi', 'extensions') : null
}

function skillDirOf(scope: 'global' | 'project', cwd: string, agentDir: string): string | null {
  if (scope === 'global') return join(agentDir, 'skills')
  return cwd.trim() ? join(resolve(cwd), '.pi', 'skills') : null
}

const oneLine = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim()

async function scanExtensionDir(dir: string, scope: 'global' | 'project'): Promise<PiLocalExtensionView[]> {
  if (!existsSync(dir)) return []
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const out: PiLocalExtensionView[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    if (entry.isDirectory()) {
      const index = ['index.ts', 'index.js'].map((name) => join(dir, entry.name, name)).find((path) => existsSync(path))
      // 目录名加后缀拦不住 pi 扫描，所以目录型扩展只展示、不提供开关
      if (index) out.push({ id: `${scope}:${entry.name}/`, name: entry.name, scope, path: index, enabled: true, toggleable: false })
      continue
    }
    if (!entry.isFile()) continue
    const enabled = EXT_FILE_RE.test(entry.name)
    const disabled = DISABLED_EXT_RE.test(entry.name)
    if (!enabled && !disabled) continue
    const full = join(dir, entry.name)
    const baseName = disabled ? entry.name.replace(/\.disabled$/i, '') : entry.name
    out.push({
      id: `${scope}:${baseName}`,
      name: baseName,
      scope,
      path: full,
      enabled,
      toggleable: true
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export async function listLocalExtensions(cwd = '', agentDir = PI_AGENT_DIR): Promise<PiLocalExtensionView[]> {
  const globalDir = extDirOf('global', cwd, agentDir)!
  const projectDir = extDirOf('project', cwd, agentDir)
  const [globalItems, projectItems] = await Promise.all([
    scanExtensionDir(globalDir, 'global'),
    projectDir ? scanExtensionDir(projectDir, 'project') : Promise.resolve([])
  ])
  return [...globalItems, ...projectItems]
}

export async function toggleLocalExtension(
  targetPath: string,
  enable: boolean,
  cwd = '',
  agentDir = PI_AGENT_DIR
): Promise<PiCustomActionResult> {
  const abs = resolve(targetPath)
  const allowedRoots = [extDirOf('global', cwd, agentDir), extDirOf('project', cwd, agentDir)].filter((d): d is string => !!d).map((d) => resolve(d))
  const inRoot = allowedRoots.some((root) => abs.toLowerCase().startsWith(`${root.toLowerCase()}${process.platform === 'win32' ? '\\' : '/'}`))
  if (!inRoot) {
    return { ok: false, error: pick('只能切换 pi 扩展目录内的本地单文件扩展', 'Can only toggle local extensions inside pi extension directories') }
  }
  if (!existsSync(abs)) {
    return { ok: false, error: pick('目标扩展文件不存在', 'Target extension file not found') }
  }
  const file = basename(abs)
  if (enable) {
    if (!DISABLED_EXT_RE.test(file)) return { ok: true, path: abs }
    const next = abs.replace(/\.disabled$/i, '')
    if (existsSync(next)) return { ok: false, error: pick('同名启用文件已存在', 'An enabled extension with this name already exists') }
    await rename(abs, next)
    return { ok: true, path: next, message: pick(`已启用本地扩展「${basename(next)}」，新会话或重载后生效。`, `Enabled local extension "${basename(next)}".`) }
  }
  if (!EXT_FILE_RE.test(file)) return { ok: true, path: abs }
  const next = `${abs}.disabled`
  if (existsSync(next)) return { ok: false, error: pick('同名禁用备份文件已存在', 'A disabled file with this name already exists') }
  await rename(abs, next)
  return { ok: true, path: next, message: pick(`已停用本地扩展「${file}」，新会话或重载后生效。`, `Disabled local extension "${file}".`) }
}

export async function createLocalExtension(
  request: PiCreateLocalAssetRequest,
  agentDir = PI_AGENT_DIR
): Promise<PiCustomActionResult> {
  const slug = String(request.name ?? '').trim().replace(/\.(?:[cm]?ts|[cm]?js)$/i, '')
  if (!SAFE_SLUG.test(slug)) {
    return { ok: false, error: pick('扩展名仅支持字母、数字、_ 和 -（最长 64 字符）', 'Extension name may only contain letters, digits, _ and - (max 64 chars)') }
  }
  const dir = extDirOf(request.scope, request.cwd ?? '', agentDir)
  if (!dir) return { ok: false, error: pick('当前没有打开项目目录', 'No active project folder') }
  const target = join(dir, `${slug}.ts`)
  if (existsSync(target) || existsSync(`${target}.disabled`)) {
    return { ok: false, error: pick(`本地扩展「${slug}.ts」已存在`, `Local extension "${slug}.ts" already exists`) }
  }
  const desc = oneLine(request.description) || `Custom pi extension: ${slug}`
  const template = `// ${desc}
// ${pick('pi 原生单文件扩展：可注册自定义工具、斜杠命令或生命周期钩子', 'Native single-file pi extension: registers tools, slash commands or lifecycle hooks')}
export default function (pi) {
  pi.registerCommand('${slug}', {
    description: ${JSON.stringify(desc)},
    handler: async (args, ctx) => {
      ctx.ui?.notify?.(${JSON.stringify(`${slug}: `)} + (args || 'ok'), 'info')
    }
  })

  // ${pick('示例：在每轮 Agent 启动前读取上下文或追加轻量逻辑', 'Example: read context or add light logic before each agent turn')}
  // pi.on('before_agent_start', async (event, ctx) => {})
}
`
  await mkdir(dir, { recursive: true })
  await atomicWriteFile(target, template)
  return {
    ok: true,
    path: target,
    message: pick(`已创建本地 pi 扩展「${slug}.ts」`, `Created local pi extension "${slug}.ts"`)
  }
}

export async function createLocalSkill(
  request: PiCreateLocalAssetRequest,
  agentDir = PI_AGENT_DIR
): Promise<PiCustomActionResult> {
  const slug = String(request.name ?? '').trim().toLowerCase()
  if (!SKILL_NAME.test(slug)) {
    return { ok: false, error: pick('Skill 名称只能用小写字母、数字和单个 -（最长 64 字符）', 'Skill names may only use lowercase letters, digits and single hyphens (max 64 chars)') }
  }
  const dir = skillDirOf(request.scope, request.cwd ?? '', agentDir)
  if (!dir) return { ok: false, error: pick('当前没有打开项目目录', 'No active project folder') }
  const skillDir = join(dir, slug)
  const target = join(skillDir, 'SKILL.md')
  if (existsSync(target)) {
    return { ok: false, error: pick(`Skill「${slug}」已存在`, `Skill "${slug}" already exists`) }
  }
  const desc = oneLine(request.description) || pick(`当用户需要 ${slug} 相关工作流时按此规范执行`, `Use when the user needs the ${slug} workflow`)
  const template = `---
name: ${slug}
description: ${JSON.stringify(desc)}
---

# ${slug}

${pick('## 适用场景\n- 描述何时触发这个 Skill。\n\n## 执行步骤\n1. 先核对当前项目上下文与前置条件。\n2. 按步骤执行并给出清晰验证结果。', '## When to use\n- Describe what should trigger this skill.\n\n## Steps\n1. Check the project context and prerequisites.\n2. Follow the steps and report clear verification results.')}
`
  await mkdir(skillDir, { recursive: true })
  await atomicWriteFile(target, template)
  return {
    ok: true,
    path: target,
    message: pick(`已创建本地 Skill「${slug}」`, `Created local Skill "${slug}"`)
  }
}

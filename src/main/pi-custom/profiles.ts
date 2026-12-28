import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
import { PI_AGENT_DIR, YAN_DIR } from '../paths'
import { pick } from '../../shared/ui-lang'
import { THINKING_LEVELS } from '../../shared/thinking-levels'
import type {
  PiAgentProfile,
  PiCustomActionResult,
  PiProfilesView
} from '../../shared/pi-custom'
import { readInstructionLayer, saveInstructionLayer } from './instructions'
import { saveProjectPiSettings } from './project-settings'

// 每次读取时生成：写成常量会把文案固定在启动时的界面语言
const builtinProfiles = (): PiAgentProfile[] => [
  {
    id: 'builtin:deep-dev',
    name: pick('深度研发', 'Deep development'),
    description: pick('高推理强度 + 严格源码验证与单测优先，适合架构重构与复杂排错。', 'High reasoning effort with strict source checks and tests first; for refactoring and hard bugs.'),
    builtin: true,
    defaultThinkingLevel: 'high',
    appendSystem: [
      pick('## 研发模式约定', '## Development rules'),
      pick('- 修改代码前先阅读完整相关实现与既有测试，避免凭猜测改动。', '- Read the full implementation and existing tests before changing code; do not guess.'),
      pick('- 改动后运行对应单测与类型检查，并明确汇报命令与结果。', '- Run the matching tests and type checks after each change, and report the commands and results.'),
      pick('- 回答精炼，优先给出可执行的结论与文件定位。', '- Keep answers concise; lead with actionable conclusions and file locations.')
    ].join('\n')
  },
  {
    id: 'builtin:writing',
    name: pick('文档与写作', 'Docs and writing'),
    description: pick('结构清晰、克制精准的中文技术与产品表达，避免 AI 套话。', 'Clear, precise technical and product writing without filler.'),
    builtin: true,
    defaultThinkingLevel: 'medium',
    appendSystem: [
      pick('## 写作模式约定', '## Writing rules'),
      pick('- 结论先行，逻辑分层清晰，段落简短易扫读。', '- Lead with the conclusion; keep the structure clear and paragraphs short.'),
      pick('- 不堆砌空洞形容词和模板化过渡语，尽量使用具体事实与数据支撑。', '- Avoid empty adjectives and stock transitions; support claims with concrete facts and data.'),
      pick('- 保留专有名词、代码与命令原样。', '- Keep proper nouns, code and commands unchanged.')
    ].join('\n')
  },
  {
    id: 'builtin:research',
    name: pick('深度调研', 'Deep research'),
    description: pick('多源交叉核对、附带可追溯来源与利弊对比表，适合方案选型。', 'Cross-checks sources, with citations and trade-off tables; for choosing between options.'),
    builtin: true,
    defaultThinkingLevel: 'high',
    appendSystem: [
      pick('## 调研模式约定', '## Research rules'),
      pick('- 结论必须区分「已验证事实」与「推断/建议」，给出明确来源依据。', '- Separate verified facts from inferences and suggestions, and cite sources.'),
      pick('- 多方案对比优先用结构化表格呈现核心差异、成本与风险边界。', '- Compare options in a table covering key differences, cost and risk.'),
      pick('- 发现信息缺失或矛盾时主动指出，不强行补全。', '- Point out missing or conflicting information instead of filling gaps.')
    ].join('\n')
  }
]

function profilesFile(dataDir = YAN_DIR): string {
  return join(dataDir, 'agent-profiles.json')
}

async function readUserProfiles(dataDir = YAN_DIR): Promise<PiAgentProfile[]> {
  const path = profilesFile(dataDir)
  if (!existsSync(path)) return []
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as { profiles?: unknown[] }
    if (!Array.isArray(parsed?.profiles)) return []
    return parsed.profiles
      .filter((item): item is PiAgentProfile =>
        !!item && typeof item === 'object' &&
        typeof (item as PiAgentProfile).id === 'string' &&
        typeof (item as PiAgentProfile).name === 'string'
      )
      .map((item) => ({
        id: item.id.trim(),
        name: item.name.trim(),
        description: String(item.description ?? '').trim(),
        ...(typeof item.defaultProvider === 'string' && item.defaultProvider.trim() ? { defaultProvider: item.defaultProvider.trim() } : {}),
        ...(typeof item.defaultModel === 'string' && item.defaultModel.trim() ? { defaultModel: item.defaultModel.trim() } : {}),
        ...(typeof item.defaultThinkingLevel === 'string' && THINKING_LEVELS.includes(item.defaultThinkingLevel) ? { defaultThinkingLevel: item.defaultThinkingLevel } : {}),
        ...(typeof item.appendSystem === 'string' && item.appendSystem.trim() ? { appendSystem: item.appendSystem } : {})
      }))
  } catch {
    return []
  }
}

export async function listPiProfiles(dataDir = YAN_DIR): Promise<PiProfilesView> {
  const user = await readUserProfiles(dataDir)
  return { ok: true, profiles: [...builtinProfiles(), ...user] }
}

export async function savePiProfile(profile: Omit<PiAgentProfile, 'builtin'>, dataDir = YAN_DIR): Promise<PiCustomActionResult> {
  const name = String(profile.name ?? '').trim()
  if (!name) return { ok: false, error: pick('预设名称不能为空', 'Profile name cannot be empty') }
  const rawId = String(profile.id ?? '').trim() || `user:${name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 32)}-${Date.now().toString(36)}`
  if (rawId.startsWith('builtin:')) return { ok: false, error: pick('内置预设不可覆盖，请另存为自定义预设', 'Built-in profiles are read-only; save as a custom profile') }

  const clean: PiAgentProfile = {
    id: rawId,
    name: name.slice(0, 60),
    description: String(profile.description ?? '').trim().slice(0, 200),
    ...(profile.defaultProvider?.trim() ? { defaultProvider: profile.defaultProvider.trim() } : {}),
    ...(profile.defaultModel?.trim() ? { defaultModel: profile.defaultModel.trim() } : {}),
    ...(profile.defaultThinkingLevel && THINKING_LEVELS.includes(profile.defaultThinkingLevel) ? { defaultThinkingLevel: profile.defaultThinkingLevel } : {}),
    ...(profile.appendSystem?.trim() ? { appendSystem: profile.appendSystem.trim() } : {})
  }

  const list = await readUserProfiles(dataDir)
  const idx = list.findIndex((p) => p.id === clean.id)
  if (idx >= 0) list[idx] = clean
  else list.push(clean)

  const path = profilesFile(dataDir)
  await mkdir(dirname(path), { recursive: true })
  await atomicWriteFile(path, `${JSON.stringify({ version: 1, profiles: list }, null, 2)}\n`)
  return { ok: true, path, message: pick(`已保存身份预设「${clean.name}」。`, `Saved profile "${clean.name}".`) }
}

export async function deletePiProfile(id: string, dataDir = YAN_DIR): Promise<PiCustomActionResult> {
  const cleanId = String(id ?? '').trim()
  if (!cleanId || cleanId.startsWith('builtin:')) {
    return { ok: false, error: pick('内置预设不可删除', 'Built-in profiles cannot be deleted') }
  }
  const list = await readUserProfiles(dataDir)
  const next = list.filter((p) => p.id !== cleanId)
  if (next.length === list.length) return { ok: false, error: pick('未找到该自定义预设', 'Custom profile not found') }
  const path = profilesFile(dataDir)
  await atomicWriteFile(path, `${JSON.stringify({ version: 1, profiles: next }, null, 2)}\n`)
  return { ok: true, path, message: pick('已删除自定义预设。', 'Deleted custom profile.') }
}

/** 将预设落盘为纯 pi 原生文件（APPEND_SYSTEM.md + settings.json），不引入黑盒运行时层 */
export async function applyPiProfile(
  profileId: string,
  scope: 'global' | 'project',
  cwd = '',
  opts: { agentDir?: string; dataDir?: string } = {}
): Promise<PiCustomActionResult> {
  const agentDir = opts.agentDir ?? PI_AGENT_DIR
  const dataDir = opts.dataDir ?? YAN_DIR
  const { profiles } = await listPiProfiles(dataDir)
  const hit = profiles.find((p) => p.id === profileId)
  if (!hit) return { ok: false, error: pick('未找到指定预设', 'Profile not found') }
  if (scope === 'project' && !cwd.trim()) {
    return { ok: false, error: pick('请先打开一个项目再套用到项目作用域', 'Open a project first to apply a profile to project scope') }
  }

  // 1. 写入 APPEND_SYSTEM.md（若预设含追加指令）
  if (hit.appendSystem !== undefined) {
    const slot = scope === 'project' ? 'project-append' : 'global-append'
    const current = await readInstructionLayer(slot, cwd, agentDir)
    if (!current.ok) return { ok: false, error: current.error }
    const saved = await saveInstructionLayer(slot, hit.appendSystem, current.content, cwd, agentDir)
    if (!saved.ok) return saved
  }

  // 2. 写入 settings.json（模型与思考等级）
  if (scope === 'project') {
    const res = await saveProjectPiSettings(cwd, {
      ...(hit.defaultProvider ? { defaultProvider: hit.defaultProvider } : {}),
      ...(hit.defaultModel ? { defaultModel: hit.defaultModel } : {}),
      ...(hit.defaultThinkingLevel ? { defaultThinkingLevel: hit.defaultThinkingLevel } : {})
    })
    if (!res.ok) return res
  } else {
    const settingsPath = join(agentDir, 'settings.json')
    let doc: Record<string, unknown> = {}
    if (existsSync(settingsPath)) {
      try {
        const parsed = JSON.parse((await readFile(settingsPath, 'utf8')).replace(/^\uFEFF/, ''))
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) doc = { ...(parsed as Record<string, unknown>) }
      } catch {}
    }
    if (hit.defaultProvider) doc.defaultProvider = hit.defaultProvider
    if (hit.defaultModel) doc.defaultModel = hit.defaultModel
    if (hit.defaultThinkingLevel) doc.defaultThinkingLevel = hit.defaultThinkingLevel
    await mkdir(dirname(settingsPath), { recursive: true })
    await atomicWriteFile(settingsPath, `${JSON.stringify(doc, null, 2)}\n`)
  }

  return {
    ok: true,
    message: pick(
      `已将预设「${hit.name}」写入${scope === 'project' ? '当前项目 .pi/' : '全局 pi 原生'}配置（APPEND_SYSTEM.md 与 settings.json），新会话或重载后生效。`,
      `Applied profile "${hit.name}" to ${scope === 'project' ? 'project .pi/' : 'global pi-native'} files (APPEND_SYSTEM.md & settings.json).`
    )
  }
}

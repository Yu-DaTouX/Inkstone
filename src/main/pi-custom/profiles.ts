import { withPiSettingsFileLock } from '../pi-settings-file-lock'
import { isRestoredReadonly } from '../restored-readonly'
import { readFile, rm, rmdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
import { modifyPiSettings, readJson, withPiSettingsLock } from '../native-compaction-line'
import { PI_AGENT_DIR, YAN_DIR } from '../paths'
import { readPersistedJson } from '../persisted-document'
import { pick } from '../../shared/ui-lang'
import { THINKING_LEVELS } from '../../shared/thinking-levels'
import type { PiAgentProfile, PiCustomActionResult, PiProfilesView } from '../../shared/pi-custom'
import { resolveInstructionPath } from './instructions'
import { projectPiSettingsPath } from './project-settings'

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

interface AppliedSetting {
  value: string
  before?: unknown
}

/** 套用前的状态；取消时按它恢复，套用后被用户改过的部分不动。 */
interface AppliedProfile {
  id: string
  name: string
  appendBefore: string | null
  block: string | null
  settingsExisted: boolean
  settings: Record<string, AppliedSetting>
}

interface ProfileFiles {
  append: string | null
  settings: string | null
}

interface SwitchJournal {
  before: ProfileFiles
  after: ProfileFiles
}

interface ProfilesDoc {
  pending?: Record<string, SwitchJournal>
  profiles: PiAgentProfile[]
  applied: Record<string, AppliedProfile>
}

type ProfileScope = 'global' | 'project'
interface ProfileDirs {
  agentDir?: string
  dataDir?: string
}

const isObj = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

function profilesFile(dataDir = YAN_DIR): string {
  return join(dataDir, 'agent-profiles.json')
}

function parseProfile(item: unknown): PiAgentProfile[] {
  if (!isObj(item) || typeof item.id !== 'string' || typeof item.name !== 'string') return []
  const text = (key: string): string => typeof item[key] === 'string' ? (item[key] as string).trim() : ''
  const level = text('defaultThinkingLevel')
  return [{
    id: item.id.trim(),
    name: item.name.trim(),
    description: text('description'),
    ...(text('defaultProvider') ? { defaultProvider: text('defaultProvider') } : {}),
    ...(text('defaultModel') ? { defaultModel: text('defaultModel') } : {}),
    ...(THINKING_LEVELS.includes(level) ? { defaultThinkingLevel: level } : {}),
    ...(text('appendSystem') ? { appendSystem: text('appendSystem') } : {})
  }]
}

function parseApplied(value: unknown): Record<string, AppliedProfile> {
  if (!isObj(value)) return {}
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    if (!isObj(item) || typeof item.id !== 'string' || typeof item.name !== 'string' || !isObj(item.settings)) return []
    const settings = Object.fromEntries(Object.entries(item.settings).filter((entry): entry is [string, AppliedSetting] =>
      isObj(entry[1]) && typeof entry[1].value === 'string'))
    return [[key, {
      id: item.id,
      name: item.name,
      appendBefore: typeof item.appendBefore === 'string' ? item.appendBefore : null,
      block: typeof item.block === 'string' && item.block ? item.block : null,
      settingsExisted: item.settingsExisted !== false,
      settings
    }]]
  }))
}

function appliedFile(dataDir = YAN_DIR): string {
  return join(dataDir, 'agent-profiles-applied.json')
}

async function readDoc(dataDir = YAN_DIR): Promise<ProfilesDoc> {
  const doc = await readPersistedJson<ProfilesDoc>(
    profilesFile(dataDir),
    (value) => {
      if (!isObj(value)) throw new Error(pick('预设文件格式无效，已拒绝覆盖', 'The profiles file is invalid. Refusing to overwrite'))
      return {
        profiles: Array.isArray(value.profiles) ? value.profiles.flatMap(parseProfile) : [],
        applied: parseApplied(value.applied),
        pending: isObj(value.pending) ? value.pending as Record<string, SwitchJournal> : {}
      }
    },
    () => ({ profiles: [], applied: {} }),
    (backup) => {
      console.warn(`[pi-profiles] the profiles file was corrupt and was backed up to ${backup}`)
      return writeLibrary([], dataDir)
    }
  )
  const raw = await readText(appliedFile(dataDir))
  const migrate = Object.keys(doc.applied).length > 0 || Object.keys(doc.pending ?? {}).length > 0
  if (raw !== null) {
    const saved: unknown = JSON.parse(raw)
    if (!isObj(saved) || saved.version !== 1 || !isObj(saved.applied)) throw badSettings(appliedFile(dataDir))
    doc.applied = { ...doc.applied, ...parseApplied(saved.applied) }
    doc.pending = { ...doc.pending, ...(isObj(saved.pending) ? saved.pending as Record<string, SwitchJournal> : {}) }
  }
  if (migrate && !isRestoredReadonly()) {
    await writeDoc(doc, dataDir)
    await writeLibrary(doc.profiles, dataDir)
  }
  return doc
}

function writeLibrary(profiles: PiAgentProfile[], dataDir = YAN_DIR): Promise<void> {
  return atomicWriteFile(profilesFile(dataDir), JSON.stringify({ version: 1, profiles }, null, 2) + '\n', { durable: true, strictReplace: true })
}

function writeDoc({ applied, pending }: ProfilesDoc, dataDir = YAN_DIR): Promise<void> {
  return atomicWriteFile(appliedFile(dataDir), JSON.stringify({ version: 1, applied, pending }, null, 2) + '\n', { durable: true, strictReplace: true })
}

let queue: Promise<unknown> = Promise.resolve()

/** 预设文件与它写出的配置要一起变，几步操作不能交错。 */
function serialized(run: () => Promise<PiCustomActionResult>): Promise<PiCustomActionResult> {
  const next = queue.then(run, run).catch((error): PiCustomActionResult => ({ ok: false, error: messageOf(error) }))
  queue = next
  return next
}

function scopeKey(scope: ProfileScope, cwd: string): string {
  if (scope === 'global') return 'global'
  const root = resolve(cwd.trim())
  return `project:${process.platform === 'win32' ? root.toLowerCase() : root}`
}

function targets(scope: ProfileScope, cwd: string, agentDir: string): { append: string; settings: string } {
  return {
    append: resolveInstructionPath(scope === 'global' ? 'global-append' : 'project-append', cwd, agentDir)!,
    settings: scope === 'global' ? join(agentDir, 'settings.json') : projectPiSettingsPath(cwd)
  }
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function badSettings(path: string): Error {
  return new Error(pick(`${path} 不是有效的 JSON 对象，未改动任何文件`, `${path} is not a valid JSON object. Nothing was changed`))
}

function appended(before: string | null, block: string): string {
  const own = before?.trimEnd() ?? ''
  return own ? `${own}\n\n${block}\n` : `${block}\n`
}

/** 返回去掉预设后的内容；null 表示应删除文件，undefined 表示找不到预设原文。 */
function withoutBlock(current: string, record: AppliedProfile): string | null | undefined {
  if (!record.block) return undefined
  const expected = appended(record.appendBefore, record.block)
  if (current === record.appendBefore) return undefined
  if (current === expected) return record.appendBefore
  // 只有原文和追加位置都没变，才有把握移除这一段。后续手写内容逐字保留。
  if (!current.startsWith(expected)) return undefined
  const suffix = current.slice(expected.length)
  if (suffix.includes(record.block)) return undefined
  return (record.appendBefore ?? '') + (record.appendBefore && !record.appendBefore.endsWith('\n') ? '\n' : '') + suffix
}

async function stillApplied(record: AppliedProfile, scope: ProfileScope, cwd: string, agentDir: string): Promise<boolean> {
  const path = targets(scope, cwd, agentDir)
  const text = await readText(path.append).catch(() => null)
  if (text && withoutBlock(text, record) !== undefined) return true
  const settings = await readJson(path.settings)
  return Object.entries(record.settings).some(([key, { value, before }]) => value !== before && settings?.[key] === value)
}

async function restore(record: AppliedProfile, scope: ProfileScope, cwd: string, agentDir: string): Promise<{ edited: boolean }> {
  const path = targets(scope, cwd, agentDir)
  const settings = await readJson(path.settings)
  if (!settings) throw badSettings(path.settings)

  const changed = Object.entries(record.settings).filter(([key, item]) => settings[key] === item.value && item.before !== item.value)
  if (changed.length > 0) {
    const empty = await withPiSettingsLock(() => modifyPiSettings<boolean>(path.settings, (doc) => {
      if (!doc) throw badSettings(path.settings)
      const next = { ...doc }
      for (const [key, item] of changed) {
        if (next[key] !== item.value) continue
        if (item.before === undefined) delete next[key]
        else next[key] = item.before
      }
      return { next, result: Object.keys(next).length === 0 }
    }))
    if (empty && !record.settingsExisted) await rm(path.settings, { force: true })
  }

  let edited = false
  const current = await readText(path.append)
  if (record.block && current !== null) {
    const rest = withoutBlock(current, record)
    if (rest === undefined) edited = true
    else if (rest === null) await rm(path.append)
    else await atomicWriteFile(path.append, rest)
  }
  // 套用时新建的 .pi 若已空就一并收走；非空时 rmdir 会失败，正好保留
  if (scope === 'project') await rmdir(dirname(path.append)).catch(() => undefined)
  return { edited }
}

async function replaceText(file: string, content: string | null): Promise<void> {
  if (content === null) await rm(file, { force: true })
  else await atomicWriteFile(file, content, { durable: true, strictReplace: true })
}

// 提交前 applied 始终指向旧预设。只回滚仍与本次写入一致的文件，不覆盖退出后的手工编辑。
async function recoverSwitch(doc: ProfilesDoc, scope: ProfileScope, cwd: string, opts: ProfileDirs): Promise<void> {
  const key = scopeKey(scope, cwd)
  const journal = doc.pending?.[key]
  if (!journal || isRestoredReadonly()) return
  const path = targets(scope, cwd, opts.agentDir ?? PI_AGENT_DIR)
  const { before, after } = journal
  if (before.append !== after.append && await readText(path.append) === after.append) await replaceText(path.append, before.append)
  if (before.settings !== after.settings && await readText(path.settings) === after.settings) {
    await withPiSettingsLock(() => withPiSettingsFileLock(path.settings, async () => {
      if (await readText(path.settings) === after.settings) await replaceText(path.settings, before.settings)
    }))
  }
  const pending = { ...doc.pending }
  delete pending[key]
  await writeDoc({ ...doc, pending }, opts.dataDir)
  doc.pending = pending
}

export function listPiProfiles(cwd = '', opts: ProfileDirs = {}): Promise<PiProfilesView> {
  const next = queue.then(() => listProfiles(cwd, opts))
  queue = next
  return next
}

async function listProfiles(cwd: string, opts: ProfileDirs): Promise<PiProfilesView> {
  const agentDir = opts.agentDir ?? PI_AGENT_DIR
  try {
    const doc = await readDoc(opts.dataDir)
    const active: PiProfilesView['active'] = {}
    for (const scope of ['global', 'project'] as const) {
      if (scope === 'project' && !cwd.trim()) continue
      await recoverSwitch(doc, scope, cwd, opts)
      const record = doc.applied[scopeKey(scope, cwd)]
      if (record && await stillApplied(record, scope, cwd, agentDir)) active[scope] = { id: record.id, name: record.name }
    }
    return { ok: true, profiles: [...builtinProfiles(), ...doc.profiles], active }
  } catch (error) {
    return { ok: false, profiles: builtinProfiles(), active: {}, error: messageOf(error) }
  }
}

export function savePiProfile(profile: Omit<PiAgentProfile, 'builtin'>, dataDir = YAN_DIR): Promise<PiCustomActionResult> {
  return serialized(async () => {
    const name = String(profile?.name ?? '').trim()
    if (!name) return { ok: false, error: pick('预设名称不能为空', 'Profile name cannot be empty') }
    const id = String(profile.id ?? '').trim() || `user:${name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 32)}-${Date.now().toString(36)}`
    if (id.startsWith('builtin:')) return { ok: false, error: pick('内置预设不可覆盖，请另存为自定义预设', 'Built-in profiles are read-only; save as a custom profile') }
    const [clean] = parseProfile({ ...profile, id, name: name.slice(0, 60), description: String(profile.description ?? '').trim().slice(0, 200) })
    if (!clean.appendSystem && !clean.defaultThinkingLevel && !clean.defaultModel) {
      return { ok: false, error: pick('请至少填写追加指令或思考等级', 'Enter appended instructions or a thinking level') }
    }

    const doc = await readDoc(dataDir)
    const at = doc.profiles.findIndex((item) => item.id === clean.id)
    if (at >= 0) doc.profiles[at] = clean
    else doc.profiles.push(clean)
    await writeLibrary(doc.profiles, dataDir)
    return { ok: true, path: profilesFile(dataDir), message: pick(`已保存预设「${clean.name}」`, `Saved profile "${clean.name}"`) }
  })
}

export function deletePiProfile(id: string, dataDir = YAN_DIR): Promise<PiCustomActionResult> {
  return serialized(async () => {
    const target = String(id ?? '').trim()
    if (!target || target.startsWith('builtin:')) {
      return { ok: false, error: pick('内置预设不可删除', 'Built-in profiles cannot be deleted') }
    }
    const doc = await readDoc(dataDir)
    const profiles = doc.profiles.filter((item) => item.id !== target)
    if (profiles.length === doc.profiles.length) return { ok: false, error: pick('未找到该自定义预设', 'Custom profile not found') }
    await writeLibrary(profiles, dataDir)
    return { ok: true, path: profilesFile(dataDir), message: pick('已删除预设', 'Deleted profile') }
  })
}

/** 预设只写 pi 原生文件（APPEND_SYSTEM.md 末尾一段 + settings.json 的几个键），不引入运行时层。 */
export function applyPiProfile(profileId: string, scope: ProfileScope, cwd = '', opts: ProfileDirs = {}): Promise<PiCustomActionResult> {
  return serialized(async () => {
    const agentDir = opts.agentDir ?? PI_AGENT_DIR
    if (scope === 'project' && !cwd.trim()) return { ok: false, error: pick('请先打开一个项目', 'Open a project first') }
    const doc = await readDoc(opts.dataDir)
    const profile = [...builtinProfiles(), ...doc.profiles].find((item) => item.id === profileId)
    if (!profile) return { ok: false, error: pick('未找到指定预设', 'Profile not found') }

    const key = scopeKey(scope, cwd)
    await recoverSwitch(doc, scope, cwd, opts)
    const path = targets(scope, cwd, agentDir)
    const before = { append: await readText(path.append), settings: await readText(path.settings) }
    const settings = await readJson(path.settings)
    if (!settings) throw badSettings(path.settings)
    const original = JSON.stringify(settings)
    let appendBefore = before.append
    let settingsExisted = before.settings !== null
    const previous = doc.applied[key]
    if (previous) {
      if (appendBefore !== null) {
        const rest = withoutBlock(appendBefore, previous)
        if (rest !== undefined) appendBefore = rest
      }
      for (const [name, item] of Object.entries(previous.settings)) {
        if (settings[name] !== item.value) continue
        if (item.before === undefined) delete settings[name]
        else settings[name] = item.before
      }
      if (!previous.settingsExisted && !Object.keys(settings).length) settingsExisted = false
    }

    const block = profile.appendSystem ?? null
    const wanted = Object.entries({
      defaultProvider: profile.defaultProvider,
      defaultModel: profile.defaultModel,
      defaultThinkingLevel: profile.defaultThinkingLevel
    }).filter((entry): entry is [string, string] => !!entry[1])
    const record: AppliedProfile = {
      id: profile.id,
      name: profile.name,
      appendBefore,
      block,
      settingsExisted,
      settings: Object.fromEntries(wanted.map(([name, value]) => [name, { value, ...(settings[name] === undefined ? {} : { before: settings[name] }) }]))
    }
    Object.assign(settings, Object.fromEntries(wanted))
    const after = {
      append: block ? appended(appendBefore, block) : appendBefore,
      settings: !settingsExisted && !Object.keys(settings).length ? null
        : JSON.stringify(settings) === original ? before.settings : JSON.stringify(settings, null, 2) + '\n'
    }
    const pending = { ...doc.pending, [key]: { before, after } }
    await writeDoc({ ...doc, pending }, opts.dataDir)
    try {
      if (before.append !== after.append) await replaceText(path.append, after.append)
      if (before.settings !== after.settings) {
        await withPiSettingsLock(() => withPiSettingsFileLock(path.settings, async () => {
          if (await readText(path.settings) !== before.settings) throw badSettings(path.settings)
          await replaceText(path.settings, after.settings)
        }))
      }
      await writeDoc({ ...doc, applied: { ...doc.applied, [key]: record } }, opts.dataDir)
    } catch (error) {
      await recoverSwitch({ ...doc, pending }, scope, cwd, opts)
      throw error
    }
    return { ok: true, message: pick(`已使用预设「${profile.name}」，新会话或重载后生效`, `Using profile "${profile.name}". Applies to new sessions or after reload`) }
  })
}

export function cancelPiProfile(scope: ProfileScope, cwd = '', opts: ProfileDirs = {}): Promise<PiCustomActionResult> {
  return serialized(async () => {
    const doc = await readDoc(opts.dataDir)
    const key = scope === 'project' && !cwd.trim() ? '' : scopeKey(scope, cwd)
    if (key) await recoverSwitch(doc, scope, cwd, opts)
    const record = doc.applied[key]
    if (!record) return { ok: false, error: pick('这里没有正在使用的预设', 'No profile is in use here') }
    const { edited } = await restore(record, scope, cwd, opts.agentDir ?? PI_AGENT_DIR)
    delete doc.applied[key]
    await writeDoc(doc, opts.dataDir)
    return {
      ok: true,
      message: edited
        ? pick('已取消预设；其中的指令被手动改过，仍保留在 APPEND_SYSTEM.md', 'Profile cancelled. Its instructions were edited by hand and remain in APPEND_SYSTEM.md')
        : pick('已取消预设并恢复原内容，新会话或重载后生效', 'Profile cancelled and previous content restored. Applies to new sessions or after reload')
    }
  })
}

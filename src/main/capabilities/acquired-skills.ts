import { existsSync } from 'node:fs'
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { isSkillProse, reviewSkillFiles, skillSecurityWarnings, type SkillSecurityFinding, type SkillSecurityReview } from '../../shared/skill-security'
import { USER_SKILL_NAME_PATTERN } from '../../shared/user-skill'
import { userSkillsDir } from '../user-skills'
import { readStrictJson } from '../persisted-document'
import { atomicWriteFile } from '../atomic-write'
import { isWindowsDeviceName } from '../win-file-names'

export type AcquiredSkillScope = 'session' | 'user'
export type SkillFileInput = { path: string; content: string | Uint8Array }
export type AcquiredSkillFile = { path: string; content: Uint8Array }
export type AcquiredSkillSource = { candidateId: string; url?: string; repository?: string; commit?: string }

export type SessionSkillEntry = {
  name: string
  description: string
  candidateId: string
  sourceUrl?: string
  commit?: string
  installedAt: string
  skillFile: string
  fileCount: number
}

type SessionSkillIndex = { version: 1; sessionId: string; skills: SessionSkillEntry[] }

export const SOURCE_META_FILE = '.inkstone-skill.json'
const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,200}$/
const skillLocks = new Map<string, Promise<void>>()

async function withSkillLock<T>(root: string, task: () => Promise<T>): Promise<T> {
  const canonical = await realpath(root).catch(() => resolve(root))
  const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical
  const previous = skillLocks.get(key) ?? Promise.resolve()
  const next = previous.then(task, task)
  const settled = next.then(() => undefined, () => undefined)
  skillLocks.set(key, settled)
  void settled.then(() => {
    if (skillLocks.get(key) === settled) skillLocks.delete(key)
  })
  return next
}

export class AcquiredSkillError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'AcquiredSkillError'
  }
}

export function parseSkillFrontmatter(text: string): { name?: string; description?: string } {
  const match = /^﻿?---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text)
  if (!match) return {}
  const lines = match[1].split(/\r?\n/)
  const out: { name?: string; description?: string } = {}
  for (let i = 0; i < lines.length; i++) {
    const field = /^(name|description):\s*(.*)$/.exec(lines[i])
    if (!field) continue
    let value = field[2].trim()
    if (/^[>|][+-]?$/.test(value)) {
      const block: string[] = []
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) block.push(lines[++i].trim())
      value = block.join(' ').trim()
    } else if (/^["']/.test(value)) {
      const quote = value[0]
      value = value.endsWith(quote) && value.length > 1 ? value.slice(1, -1) : value.slice(1)
      if (quote === '"') value = value.replace(/\\"/g, '"')
    }
    value = value.replace(/\s+/g, ' ').trim()
    if (value) out[field[1] as 'name' | 'description'] = value
  }
  return out
}

export function acquiredSkillName(...choices: Array<string | undefined>): string {
  for (const choice of choices) {
    const name = String(choice ?? '').trim().toLowerCase()
    if (name && name.length <= 64 && USER_SKILL_NAME_PATTERN.test(name) && !isWindowsDeviceName(name)) return name
  }
  throw new AcquiredSkillError('bad-name', '技能名只能用小写字母、数字和连字符，且不能用 con、nul 这类 Windows 设备名')
}

export function safeSkillRelativePath(path: string): string {
  const value = String(path).replaceAll('\\', '/')
  const parts = value.split('/')
  if (
    !value || value.includes('\0') || value.startsWith('/') || /^[A-Za-z]:/.test(value) ||
    parts.some((part) => !part || part === '.' || part === '..' || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) || isWindowsDeviceName(part))
  ) {
    throw new AcquiredSkillError('file-path', `技能文件路径不安全：${path}`)
  }
  return parts.join('/')
}

export function reviewAcquiredSkill(files: readonly AcquiredSkillFile[]): {
  review: SkillSecurityReview
  warnings: SkillSecurityFinding[]
} {
  const review = reviewSkillFiles(files, { proseRules: isSkillProse })
  return { review, warnings: skillSecurityWarnings(review) }
}

export function normalizeSkillFilePath(path: string): string {
  const raw = String(path)
  if (!raw || raw.includes('\0') || isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw) || /^[\\/]/.test(raw)) {
    throw new AcquiredSkillError('file-path', `Skill 文件路径不安全：${path}`)
  }
  const value = raw.replaceAll('\\', '/')
  if (value.split('/').some((part) => part === '..' || part === '.')) {
    throw new AcquiredSkillError('file-path', `Skill 文件路径不安全：${path}`)
  }
  return value
}

export function declaredSkillFile(root: string, path: string): { path: string; absolute: string } {
  const value = normalizeSkillFilePath(path)
  if (!/^skills\/[^/]+\/SKILL\.md$/i.test(value)) {
    throw new AcquiredSkillError('file-path', `Skill 文件必须是 skills/<name>/SKILL.md：${value}`)
  }
  const base = resolve(root)
  const absolute = resolve(base, value)
  const escaped = relative(base, absolute)
  if (/^\.\.(?:[\\/]|$)/.test(escaped) || isAbsolute(escaped)) {
    throw new AcquiredSkillError('file-path', `Skill 文件路径越界：${path}`)
  }
  return { path: value, absolute }
}

export function skillFilesLayout(
  listed: readonly SkillFileInput[]
): { files: AcquiredSkillFile[]; dirName?: string } {
  const skillMd = listed.find((file) => /(^|\/)SKILL\.md$/i.test(file.path))
  if (!skillMd) throw new AcquiredSkillError('no-skill', '候选里没有 SKILL.md，拒绝接入')
  const prefix = skillMd.path.slice(0, skillMd.path.length - 'SKILL.md'.length)
  const stray = listed.find((file) => prefix && !file.path.startsWith(prefix))
  if (stray) throw new AcquiredSkillError('multiple-skills', `一个候选只能接入一个技能；这个候选还声明了 ${stray.path}`)
  const files = listed.map((file) => ({
    path: file === skillMd ? 'SKILL.md' : file.path.slice(prefix.length),
    content: typeof file.content === 'string' ? new TextEncoder().encode(file.content) : file.content
  }))
  return { files, dirName: prefix.split('/').filter(Boolean).at(-1) }
}

export function sessionSkillsDir(root: string, sessionId: string): string {
  if (!SESSION_ID_RE.test(sessionId) || sessionId === '.' || sessionId === '..') {
    throw new AcquiredSkillError('session-id', '会话 id 不安全')
  }
  return join(root, 'capabilities', 'session-skills', sessionId)
}

function within(base: string, path: string): boolean {
  const rel = relative(resolve(base), resolve(path))
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !/^[A-Za-z]:/.test(rel)
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= 8 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error
      await new Promise((done) => setTimeout(done, 25 * (attempt + 1)))
    }
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await atomicWriteFile(file, JSON.stringify(value, null, 2))
}

async function readIndex(root: string, sessionId: string): Promise<SessionSkillIndex> {
  const file = join(sessionSkillsDir(root, sessionId), 'index.json')
  return readStrictJson<SessionSkillIndex>(file, (value) => {
    const parsed = value as SessionSkillIndex
    if (parsed?.version !== 1 || parsed.sessionId !== sessionId || !Array.isArray(parsed.skills) ||
        !parsed.skills.every(skill => typeof skill?.name === 'string' && typeof skill.skillFile === 'string')) throw new TypeError(file)
    return parsed
  }, () => ({ version: 1, sessionId, skills: [] }))
}

function hiddenSibling(target: string, kind: 'tmp' | 'old'): string {
  return join(dirname(target), `.${basename(target)}.${kind}-${randomBytes(4).toString('hex')}`)
}

export async function writeSkillDir(
  target: string,
  files: readonly AcquiredSkillFile[],
  meta: Record<string, unknown>,
  move: (from: string, to: string) => Promise<void> = renameWithRetry
): Promise<void> {
  const tmp = hiddenSibling(target, 'tmp')
  await mkdir(tmp, { recursive: true })
  try {
    for (const file of files) {
      const rel = safeSkillRelativePath(file.path)
      const out = join(tmp, ...rel.split('/'))
      await mkdir(dirname(out), { recursive: true })
      await writeFile(out, file.content)
    }
    await writeFile(join(tmp, SOURCE_META_FILE), JSON.stringify(meta, null, 2), 'utf8')
    const previous = hiddenSibling(target, 'old')
    const replacing = existsSync(target)
    if (replacing) await move(target, previous)
    try {
      await move(tmp, target)
    } catch (error) {
      if (replacing) await move(previous, target)
      throw error
    }
    if (replacing) await rm(previous, { recursive: true, force: true }).catch(() => undefined)
  } catch (error) {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

async function readMeta(dir: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(join(dir, SOURCE_META_FILE), 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}

export async function acquiredSkillToReplace(root: string, scope: AcquiredSkillScope, sessionId: string, name: string, candidateId: string): Promise<string | null> {
  return withSkillLock(root, async () => {
    if (scope === 'user') {
      const meta = await readMeta(join(userSkillsDir(root), name))
      if (!meta || meta.candidateId === undefined || meta.candidateId === candidateId) return null
      return String(meta.url ?? meta.repository ?? meta.candidateId)
    }
    const previous = (await readIndex(root, sessionId)).skills.find((skill) => skill.name === name)
    if (!previous || previous.candidateId === candidateId) return null
    return previous.sourceUrl ?? previous.candidateId
  })
}

export function installAcquiredSkill(input: Parameters<typeof installAcquiredSkillUnlocked>[0]) {
  return withSkillLock(input.root, () => installAcquiredSkillUnlocked(input))
}

async function installAcquiredSkillUnlocked(input: {
  root: string
  scope: AcquiredSkillScope
  sessionId?: string
  name: string
  description: string
  files: readonly AcquiredSkillFile[]
  source: AcquiredSkillSource
  reservedNames?: readonly string[]
}): Promise<{ scope: AcquiredSkillScope; dir: string; skillFile: string; replaced: boolean }> {
  const name = acquiredSkillName(input.name)
  const paths = input.files.map((file) => safeSkillRelativePath(file.path))
  if (!paths.includes('SKILL.md')) throw new AcquiredSkillError('no-skill', '技能缺少 SKILL.md')
  if (new Set(paths.map((path) => path.toLowerCase())).size !== paths.length) throw new AcquiredSkillError('file-path', '技能文件路径重复')
  if (paths.includes(SOURCE_META_FILE)) throw new AcquiredSkillError('file-path', `技能不能自带 ${SOURCE_META_FILE}`)
  const installedAt = new Date().toISOString()
  const meta = { version: 1, name, scope: input.scope, ...input.source, installedAt }

  if (input.scope === 'user') {
    if (input.reservedNames?.includes(name)) throw new AcquiredSkillError('name-taken', `「${name}」是砚随包技能的名字`)
    const dir = join(userSkillsDir(input.root), name)
    const existing = existsSync(dir) ? await readMeta(dir) : null
    if (existsSync(dir) && existing?.candidateId === undefined) {
      throw new AcquiredSkillError('name-taken', `我的技能里已有「${name}」，不会覆盖`)
    }
    await mkdir(userSkillsDir(input.root), { recursive: true })
    await writeSkillDir(dir, input.files, meta)
    return { scope: 'user', dir, skillFile: join(dir, 'SKILL.md'), replaced: existing !== null }
  }

  if (!input.sessionId) throw new AcquiredSkillError('session-id', '没有当前会话，无法接入本次会话技能')
  const base = sessionSkillsDir(input.root, input.sessionId)
  const dir = join(base, name)
  await mkdir(base, { recursive: true })
  const index = await readIndex(input.root, input.sessionId)
  const replaced = index.skills.some((skill) => skill.name === name)
  await writeSkillDir(dir, input.files, meta)
  const entry: SessionSkillEntry = {
    name,
    description: input.description.slice(0, 1024),
    candidateId: input.source.candidateId,
    ...(input.source.url ? { sourceUrl: input.source.url } : {}),
    ...(input.source.commit ? { commit: input.source.commit } : {}),
    installedAt,
    skillFile: join(dir, 'SKILL.md'),
    fileCount: input.files.length
  }
  index.skills = [...index.skills.filter((skill) => skill.name !== name), entry]
  try {
    await writeJsonAtomic(join(base, 'index.json'), index)
  } catch (error) {
    throw new AcquiredSkillError('index-write', `技能已写入 ${dir}，但会话索引保存失败：${error instanceof Error ? error.message : String(error)}`)
  }
  return { scope: 'session', dir, skillFile: entry.skillFile, replaced }
}

export function listSessionSkills(root: string, sessionId: string): Promise<SessionSkillEntry[]> {
  return withSkillLock(root, () => listSessionSkillsUnlocked(root, sessionId))
}

async function listSessionSkillsUnlocked(root: string, sessionId: string): Promise<SessionSkillEntry[]> {
  let base: string
  try {
    base = sessionSkillsDir(root, sessionId)
  } catch {
    return []
  }
  const index = await readIndex(root, sessionId)
  const skills: SessionSkillEntry[] = []
  for (const skill of index.skills) {
    if (typeof skill?.name !== 'string' || typeof skill.skillFile !== 'string') continue
    try {
      if (acquiredSkillName(skill.name) !== skill.name) continue
      const skillFile = join(base, skill.name, 'SKILL.md')
      const suffix = `/capabilities/session-skills/${sessionId}/${skill.name}/SKILL.md`
      if (resolve(skill.skillFile) !== resolve(skillFile) && !skill.skillFile.replaceAll('\\', '/').endsWith(suffix)) continue
      if (!within(base, skillFile) || !(await lstat(dirname(skillFile))).isDirectory() || !(await lstat(skillFile)).isFile()) continue
      skills.push({ ...skill, skillFile })
    } catch {
      // 缺失或无效的单条索引不影响其他会话技能。
    }
  }
  return skills
}

export function removeSessionSkill(root: string, sessionId: string, name: string): Promise<boolean> {
  return withSkillLock(root, () => removeSessionSkillUnlocked(root, sessionId, name))
}

async function removeSessionSkillUnlocked(root: string, sessionId: string, name: string): Promise<boolean> {
  const base = sessionSkillsDir(root, sessionId)
  const index = await readIndex(root, sessionId)
  const found = index.skills.find((skill) => skill.name === name)
  if (!found) return false
  const dir = join(base, acquiredSkillName(name))
  if (existsSync(dir) && (await lstat(dir)).isDirectory()) await rm(dir, { recursive: true, force: true })
  index.skills = index.skills.filter((skill) => skill.name !== name)
  await writeJsonAtomic(join(base, 'index.json'), index)
  return true
}

export function promoteSessionSkill(
  root: string,
  sessionId: string,
  name: string,
  reservedNames: readonly string[] = []
): Promise<{ dir: string }> {
  return withSkillLock(root, () => promoteSessionSkillUnlocked(root, sessionId, name, reservedNames))
}

async function promoteSessionSkillUnlocked(
  root: string,
  sessionId: string,
  name: string,
  reservedNames: readonly string[]
): Promise<{ dir: string }> {
  const skill = (await listSessionSkillsUnlocked(root, sessionId)).find((entry) => entry.name === name)
  if (!skill) throw new AcquiredSkillError('not-found', `本次会话没有技能「${name}」`)
  const safe = acquiredSkillName(name)
  if (reservedNames.includes(safe)) throw new AcquiredSkillError('name-taken', `「${safe}」是砚随包技能的名字`)
  const target = join(userSkillsDir(root), safe)
  if (existsSync(target)) throw new AcquiredSkillError('name-taken', `我的技能里已有「${safe}」，不会覆盖`)
  const source = join(sessionSkillsDir(root, sessionId), safe)
  await mkdir(userSkillsDir(root), { recursive: true })
  const tmp = hiddenSibling(target, 'tmp')
  try {
    await cp(source, tmp, { recursive: true, errorOnExist: true, verbatimSymlinks: true })
    const meta = (await readMeta(tmp)) ?? {}
    await writeFile(join(tmp, SOURCE_META_FILE), JSON.stringify({ ...meta, scope: 'user', promotedAt: new Date().toISOString() }, null, 2), 'utf8')
    await renameWithRetry(tmp, target)
  } catch (error) {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  await removeSessionSkillUnlocked(root, sessionId, safe)
  return { dir: target }
}

export async function acquiredUserSkillNames(root: string): Promise<Set<string>> {
  const names = new Set<string>()
  try {
    for (const entry of await readdir(userSkillsDir(root), { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && existsSync(join(userSkillsDir(root), entry.name, SOURCE_META_FILE))) names.add(entry.name)
    }
  } catch {
  }
  return names
}

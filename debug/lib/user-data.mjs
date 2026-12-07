import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { userSnapshotDir } from './env.mjs'
import { linkOrCopy, mirrorFile, pruneFiles } from './shared-files.mjs'

// 数据迁到 ~/.inkstone 后 pi 目录与砚数据目录分开放；旧布局下砚数据在 pi 目录的 yan 子目录。
const INKSTONE_PI = join(homedir(), '.inkstone', 'pi-agent')
export const REAL_PI = process.env.YAN_DEBUG_USER_PI || (existsSync(INKSTONE_PI) ? INKSTONE_PI : join(homedir(), '.pi', 'agent'))
export const REAL_DATA = process.env.YAN_DEBUG_USER_DATA || (REAL_PI === INKSTONE_PI ? join(homedir(), '.inkstone', 'yan') : join(REAL_PI, 'yan'))
const DATA_FILES = [
  'titles.json',
  'manual-titles.json',
  'session-layout.json',
  'session-chains.json',
  'compaction-lines.json',
  'usage-stats.json',
  'quota-samples.json',
  'spaces.json',
  'agent-profiles.json',
  'plugin-catalog.json',
  'work-modes.json',
  'goals.json',
  'artifact-docs.json',
  'approval-log.json'
]
const PI_FILES = ['left-panel.json']
const PI_DIRS = ['skills', 'prompts']
const SNAPSHOT_KEEP_DAYS = 30
const SECRET_KEYS = /^(apiKey|apiKeys|headers|token|accessToken|refreshToken|secret|password|authorization)$/i

function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !SECRET_KEYS.test(key)).map(([key, item]) => [key, stripSecrets(item)]))
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function recentSessions(root, days, budgetBytes, include = []) {
  if (!existsSync(root)) return []
  const since = Date.now() - days * 86400000
  const files = []
  for (const bucket of readdirSync(root)) {
    const dir = join(root, bucket)
    if (!statSync(dir).isDirectory()) continue
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) continue
      const stat = statSync(join(dir, name))
      const wanted = include.some((part) => name.includes(part))
      if (wanted || stat.mtimeMs >= since) files.push({ bucket, name, size: stat.size, mtime: wanted ? Infinity : stat.mtimeMs })
    }
  }
  files.sort((a, b) => b.mtime - a.mtime)
  const kept = []
  let total = 0
  for (const file of files) {
    if (total + file.size > budgetBytes) continue
    total += file.size
    kept.push(file)
  }
  return kept
}

export function importUserData(box, { days = 7, budgetMb = 400, include = [] } = {}) {
  const realData = REAL_DATA
  const sessions = recentSessions(join(REAL_PI, 'sessions'), days, budgetMb * 1048576, include)
  const snapshot = join(userSnapshotDir, 'sessions')
  const kept = new Set()
  let refreshed = 0
  let copied = 0
  for (const file of sessions) {
    const rel = join(file.bucket, file.name)
    kept.add(rel)
    if (mirrorFile(join(REAL_PI, 'sessions', rel), join(snapshot, rel))) refreshed++
    if (linkOrCopy(join(snapshot, rel), join(box.sessionsDir, rel)) === 'copy') copied++
  }
  pruneFiles(snapshot, kept, Date.now() - Math.max(days, SNAPSHOT_KEEP_DAYS) * 86400000)
  mkdirSync(box.sessionsDir, { recursive: true })
  for (const name of DATA_FILES) {
    if (existsSync(join(realData, name))) cpSync(join(realData, name), join(box.dataDir, name))
  }
  for (const name of PI_FILES) {
    if (existsSync(join(REAL_PI, name))) cpSync(join(REAL_PI, name), join(box.piDir, name))
  }
  for (const name of PI_DIRS) {
    if (existsSync(join(REAL_PI, name))) cpSync(join(REAL_PI, name), join(box.piDir, name), { recursive: true })
  }
  // MCP 只为让设置页列出服务：全部关闭、去掉环境变量与请求头，实例里不会启动任何服务进程。
  const mcp = readJson(join(REAL_PI, 'mcp.json'))
  if (mcp?.mcpServers) {
    const servers = Object.fromEntries(Object.entries(mcp.mcpServers).map(([name, server]) => {
      const { env: _env, headers: _headers, ...rest } = stripSecrets(server)
      return [name, { ...rest, enabled: false }]
    }))
    writeFileSync(join(box.piDir, 'mcp.json'), JSON.stringify({ mcpServers: servers }))
  }
  const desktop = readJson(join(realData, 'desktop.json'))
  if (desktop) {
    const sandboxed = {
      ...stripSecrets(desktop),
      remoteAccess: { enabled: false, relay: { enabled: false } },
      lastMainModel: undefined
    }
    writeFileSync(join(box.dataDir, 'desktop.json'), JSON.stringify(sandboxed))
  }
  const models = readJson(join(REAL_PI, 'models.json'))
  const sandboxModels = readJson(join(box.piDir, 'models.json'))
  if (models?.providers) {
    const merged = { ...stripSecrets(models), providers: { ...stripSecrets(models.providers), ...(sandboxModels?.providers ?? {}) } }
    writeFileSync(join(box.piDir, 'models.json'), JSON.stringify(merged))
  }
  return { sessions: sessions.length, sessionMb: Math.round(sessions.reduce((sum, file) => sum + file.size, 0) / 1048576), refreshed, copied }
}

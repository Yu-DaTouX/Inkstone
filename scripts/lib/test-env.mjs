import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const SANDBOX_PREFIX = 'inkstone-test-'
const HOST_ENV = /^(YAN|PI)_|_API_KEY$|_TOKEN$|^ELECTRON_RUN_AS_NODE$|^ELECTRON_RENDERER_URL$/

export async function withTestDir(prefix, run) {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  try {
    return await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function longTempEnv() {
  if (process.platform !== 'win32') return {}
  try {
    const dir = realpathSync.native(tmpdir())
    return { TEMP: dir, TMP: dir }
  } catch {
    return {}
  }
}

export function applyTestEnv() {
  for (const key of Object.keys(process.env)) {
    if (HOST_ENV.test(key)) delete process.env[key]
  }
  const { root, env } = isolatedPaths()
  Object.assign(process.env, env)
  return root
}

export function createTestSandbox(parentEnv = process.env) {
  const { root, env } = isolatedPaths()
  return {
    root,
    env: { ...Object.fromEntries(Object.entries(parentEnv).filter(([key]) => !HOST_ENV.test(key))), ...env }
  }
}

export function isolatedChildEnv() {
  return createTestSandbox().env
}

function isolatedPaths() {
  const temp = longTempEnv()
  const root = mkdtempSync(join(temp.TEMP ?? tmpdir(), SANDBOX_PREFIX))
  const paths = {
    data: join(root, 'data'),
    pi: join(root, 'pi'),
    sessions: join(root, 'sessions'),
    userdata: join(root, 'userdata'),
    downloads: join(root, 'downloads')
  }
  for (const path of Object.values(paths)) mkdirSync(path, { recursive: true })
  return {
    root,
    env: {
      ...temp,
      YAN_DATA_DIR: paths.data,
      YAN_PI_DIR: paths.pi,
      YAN_SESSIONS_DIR: paths.sessions,
      YAN_USER_DATA: paths.userdata,
      YAN_DOWNLOADS_DIR: paths.downloads,
      PI_CODING_AGENT_DIR: paths.pi
    }
  }
}

export function isIsolatedTestEnv() {
  return /inkstone-test-/.test(process.env.YAN_DATA_DIR ?? '')
}

const STALE_SANDBOX_MS = 24 * 60 * 60 * 1000

export function sweepStaleSandboxes({ dir = longTempEnv().TEMP ?? tmpdir(), maxAgeMs = STALE_SANDBOX_MS, now = Date.now() } = {}) {
  const removed = []
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return removed }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !entry.name.startsWith(SANDBOX_PREFIX)) continue
    const path = join(dir, entry.name)
    try {
      if (now - statSync(path).mtimeMs <= maxAgeMs) continue
      rmSync(path, { recursive: true, force: true, maxRetries: 3 })
      removed.push(path)
    } catch {}
  }
  return removed
}

import { pick } from '../shared/ui-lang'
import { readFile, rename, mkdir, realpath, stat, open, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join, resolve, isAbsolute } from 'node:path'
import { PI_AGENT_DIR } from './paths'
import { closestProjectTrustMatch, projectTrustedFrom } from './compaction'
import { withPiSettingsFileLock } from './pi-settings-file-lock'

export const TRUST_FILE_NAME = 'trust.json'

export interface TrustStatus {
  cwd: string
  trusted: boolean
  entry: string | null
}

async function readTable(): Promise<Record<string, unknown>> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(PI_AGENT_DIR, TRUST_FILE_NAME), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(pick('项目信任文件格式无效，已拒绝覆盖', 'The project trust file is invalid; not overwritten'))
    return raw as Record<string, unknown>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
}

const norm = (p: string): string => {
  const path = p.replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? path.toLowerCase() : path
}

async function readDefaultTrust(): Promise<unknown> {
  try {
    return (JSON.parse((await readFile(join(PI_AGENT_DIR, 'settings.json'), 'utf8')).replace(/^\uFEFF/, '')) as { defaultProjectTrust?: unknown })?.defaultProjectTrust
  } catch {
    return undefined
  }
}

function tableEntry(table: Record<string, unknown>, path: string): { key: string; trusted: boolean; distance: number } | null {
  let cur = norm(path)
  for (let distance = 0; ; distance += 1) {
    const key = Object.keys(table).find((k) => norm(k) === cur)
    if (key) return { key, trusted: table[key] === true, distance }
    const idx = cur.lastIndexOf('/')
    if (idx <= 0) return null
    cur = cur.slice(0, idx)
  }
}

export async function trustStatus(cwd: string): Promise<TrustStatus> {
  const abs = resolve(cwd)
  // 写入时用的是真实路径（setTrust 里 realpath），所以经符号链接或联接打开的目录也要按真实路径查；
  // 两种写法都命中时取离目录最近的一条，免得链接路径上层的「信任」盖过克隆时记下的「不信任」
  const real = await realpath(abs).catch(() => null)
  if (!real) return { cwd: abs, trusted: false, entry: null }
  const table = await readTable()
  const hit = closestProjectTrustMatch([tableEntry(table, abs), real !== abs ? tableEntry(table, real) : null])
  if (hit) return { cwd: abs, trusted: hit.trusted, entry: hit.key }
  return { cwd: abs, trusted: projectTrustedFrom(table, abs, await readDefaultTrust()), entry: null }
}

let writeTail: Promise<unknown> = Promise.resolve()
function setTrust(cwd: string, trusted: boolean): Promise<{ ok: boolean; entry: string; error?: string }> {
  const operation = async () => {
    let temp: string | undefined
    try {
      if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw new Error(pick('必须提供绝对目录', 'An absolute folder path is required'))
      const abs = await realpath(cwd)
      if (!(await stat(abs)).isDirectory()) throw new Error(pick('不是目录', 'Not a folder'))
      await mkdir(PI_AGENT_DIR, { recursive: true })
      const file = join(PI_AGENT_DIR, TRUST_FILE_NAME)
      return await withPiSettingsFileLock(file, async () => {
        const table = await readTable()
        const key = Object.keys(table).find((name) => norm(name) === norm(abs)) ?? abs
        table[key] = trusted
        temp = `${file}.${randomUUID()}.tmp`
        const handle = await open(temp, 'wx', 0o600)
        try { await handle.writeFile(JSON.stringify(table, null, 2), 'utf8'); await handle.sync() } finally { await handle.close() }
        await rename(temp, file)
        temp = undefined
        return { ok: true, entry: key }
      })
    } catch (error) {
      if (temp) await unlink(temp).catch(() => undefined)
      return { ok: false, entry: '', error: error instanceof Error ? error.message : String(error) }
    }
  }
  const result = writeTail.then(operation, operation)
  writeTail = result.catch(() => undefined)
  return result
}
export function allowTrust(cwd: string): Promise<{ ok: boolean; entry: string; error?: string }> {
  return setTrust(cwd, true)
}
export function revokeTrust(cwd: string): Promise<{ ok: boolean; entry: string; error?: string }> {
  return setTrust(cwd, false)
}

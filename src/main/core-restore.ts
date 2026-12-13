import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { renameSyncWithRetry } from './atomic-write'
import { AUTO_BACKUP_MARKER, isCoreBackupPath, readDataBackup } from './data-backup'

export interface CoreRestoreTargets {
  yan: string
  piAgent: string
}

export interface CoreRestoreResult {
  restored: number
  aside: string | null
}

const PENDING = 'core-restore-pending.json'

function liveTarget(path: string, targets: CoreRestoreTargets): string | null {
  const [top, ...rest] = path.split('/')
  if (!rest.length) return null
  if (top === 'yan') return join(targets.yan, ...rest)
  if (top === 'pi-agent') return join(targets.piAgent, ...rest)
  return null
}

async function checkedCoreBackup(backup: string, targets: CoreRestoreTargets): Promise<{ path: string; files: { path: string; source: string; dest: string }[] }> {
  const marker = JSON.parse(await readFile(join(backup, AUTO_BACKUP_MARKER), 'utf8')) as { format?: unknown; scope?: unknown } | null
  if (marker?.format !== 'inkstone-auto-backup' || marker.scope !== 'core') throw new Error('Not a core auto-backup')
  const { summary, manifest } = await readDataBackup(backup)
  const files = manifest.files.map((entry) => {
    const dest = isCoreBackupPath(entry.path) ? liveTarget(entry.path, targets) : null
    if (!dest) throw new Error(`Not a core file: ${entry.path}`)
    return { path: entry.path, source: join(summary.path, ...entry.path.split('/')), dest }
  })
  return { path: summary.path, files }
}

export async function scheduleCoreRestore(stateDir: string, backup: string, targets: CoreRestoreTargets): Promise<number> {
  const { path, files } = await checkedCoreBackup(backup, targets)
  await mkdir(stateDir, { recursive: true })
  const tmp = join(stateDir, `${PENDING}.${randomUUID().slice(0, 8)}.tmp`)
  await writeFile(tmp, JSON.stringify({ backup: path, requestedAt: new Date().toISOString() }), { mode: 0o600 })
  renameSyncWithRetry(tmp, join(stateDir, PENDING))
  return files.length
}

export async function cancelCoreRestore(stateDir: string): Promise<void> {
  await rm(join(stateDir, PENDING), { force: true })
}

// 在启动早期、各模块读取设置之前执行：运行中覆盖的话，退出时内存里的旧设置会再写回去
export async function applyPendingCoreRestore(stateDir: string, targets: CoreRestoreTargets, asideRoot: string): Promise<CoreRestoreResult | null> {
  const pendingPath = join(stateDir, PENDING)
  let raw: string
  try {
    raw = await readFile(pendingPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  // 先撤掉待办：恢复失败时不该每次启动都重试并弹错
  await rm(pendingPath, { force: true })
  const backup = (JSON.parse(raw) as { backup?: unknown } | null)?.backup
  if (typeof backup !== 'string' || !backup) throw new Error('Invalid pending core restore')
  const { files } = await checkedCoreBackup(backup, targets)
  const aside = join(asideRoot, `Inkstone-core-replaced-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`)
  let keptAny = false
  for (const file of files) {
    const current = await lstat(file.dest).catch(() => null)
    if (!current?.isFile()) continue
    const copy = join(aside, ...file.path.split('/'))
    await mkdir(dirname(copy), { recursive: true })
    await copyFile(file.dest, copy)
    keptAny = true
  }
  for (const file of files) {
    await mkdir(dirname(file.dest), { recursive: true })
    const tmp = `${file.dest}.core-restore-${randomUUID().slice(0, 8)}.tmp`
    await copyFile(file.source, tmp)
    renameSyncWithRetry(tmp, file.dest)
  }
  return { restored: files.length, aside: keptAny ? aside : null }
}

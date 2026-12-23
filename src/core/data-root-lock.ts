import { mkdir, open, readFile, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const queryProcess = promisify(execFile)
const IMAGE_TIMEOUT_MS = 3000

const ABANDONED_LOCK_MS = 5 * 60 * 1000
const ABANDONED_GUARD_MS = 30 * 1000
const OWN_IMAGE = basename(process.execPath).toLowerCase()

async function runningImage(pid: number): Promise<string | null> {
  if (process.platform !== 'win32') return null
  try {
    const { stdout: row } = await queryProcess('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: IMAGE_TIMEOUT_MS, windowsHide: true })
    const image = /^"([^"]+)","\d+"/m.exec(row)?.[1]
    return image ? image.toLowerCase() : null
  } catch {
    return null
  }
}

async function processStart(pid: number): Promise<string | null> {
  if (process.platform !== 'linux') return null
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] || null
  } catch {
    return null
  }
}

async function ownerAlive(owner: { pid: number; image?: string; start?: string }): Promise<boolean> {
  try {
    process.kill(owner.pid, 0)
  } catch (probeError) {
    const code = (probeError as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return false
    if (code !== 'EPERM') throw probeError
  }
  if (typeof owner.start === 'string') {
    const start = await processStart(owner.pid)
    if (start !== null && start !== owner.start) return false
  }
  const expected = typeof owner.image === 'string' ? owner.image.toLowerCase() : OWN_IMAGE
  const actual = await runningImage(owner.pid)
  return actual === null || actual === expected
}

async function staleGuard(guardPath: string): Promise<boolean> {
  try {
    return Date.now() - (await stat(guardPath)).mtimeMs > ABANDONED_GUARD_MS
  } catch {
    return false
  }
}

async function abandonedLock(lock: string): Promise<boolean> {
  try {
    const info = await stat(lock)
    return Date.now() - info.mtimeMs > ABANDONED_LOCK_MS
  } catch {
    return false
  }
}

export async function lockDataRoot(root: string): Promise<() => Promise<void>> {
  await mkdir(resolve(root), { recursive: true })
  const canonical = await realpath(resolve(root))
  const lock = join(canonical, '.runtime-writer')
  const guardPath = join(canonical, '.runtime-writer-guard')
  async function guard<T>(operation: () => Promise<T>): Promise<T> {
    let handle
    const deadline = Date.now() + IMAGE_TIMEOUT_MS + 1000
    while (Date.now() < deadline) {
      try { handle = await open(guardPath, 'wx'); break } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if (await staleGuard(guardPath)) { await unlink(guardPath).catch(() => undefined); continue }
        await new Promise(resolveWait => setTimeout(resolveWait, 10))
      }
    }
    if (!handle) throw new Error('数据目录锁正在交接或存在中断的锁守卫，请核实后重试')
    try { return await operation() } finally { await handle.close(); await unlink(guardPath) }
  }
  const nonce = randomUUID()
  await guard(async () => {
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await mkdir(lock); break } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      let owner: { pid: number; nonce: string; image?: string; start?: string }
      try { owner = JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8')) } catch {
        if (attempt !== 0 || !(await abandonedLock(lock))) throw new Error('数据目录存在未知写入者，拒绝启动；请核实 .runtime-writer')
        await rm(lock, { recursive: true, force: true })
        continue
      }
      if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw new Error('数据目录写入锁无效，拒绝启动')
      if (await ownerAlive(owner)) throw new Error(`数据目录正由进程 ${owner.pid} 使用，请先关闭正在运行的砚（包括以管理员身份运行的）后重试`)
      if (attempt !== 0) throw new Error('数据目录锁竞争，请稍后重试')
      const current = JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8')) as typeof owner
      if (current.nonce !== owner.nonce) throw new Error('数据目录锁已变化')
      await rm(lock, { recursive: true })
    }
  }
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, nonce, image: OWN_IMAGE, start: await processStart(process.pid) ?? undefined }), { flag: 'wx' })
  })
  return async () => {
    await guard(async () => {
    const owner = JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8')) as { nonce: string }
    if (owner.nonce !== nonce) throw new Error('拒绝释放其他写入者的锁')
    await rm(lock, { recursive: true })
    })
  }
}

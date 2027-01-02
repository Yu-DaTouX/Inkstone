import { createReadStream, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { link, lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

const RETRY_CODES = new Set(['EEXIST', 'EPERM', 'EACCES'])
const TRANSIENT_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
const RENAME_ATTEMPTS = 8
const RENAME_BACKOFF_MS = 25
const SYNC_RENAME_ATTEMPTS = 5
const SYNC_RENAME_BACKOFF_MS = 20

export interface AtomicWriteOptions {
  mode?: number
  syncDir?: boolean
  durable?: boolean
  strictReplace?: boolean
  createOnly?: boolean
  restrict?: (file: string) => Promise<void>
}

async function syncDirectory(file: string): Promise<void> {
  const dir = await open(dirname(file), 'r').catch(() => null)
  if (!dir) return
  try {
    await dir.sync()
  } catch {
  } finally {
    await dir.close().catch(() => undefined)
  }
}

async function writeTemp(temp: string, content: string | AsyncIterable<string>, options: AtomicWriteOptions): Promise<void> {
  if (!options.durable && !options.restrict) {
    await writeFile(temp, content, { encoding: 'utf8', flag: 'wx', mode: options.mode })
    return
  }
  const handle = await open(temp, 'wx', options.mode)
  try {
    await options.restrict?.(temp)
    if (typeof content === 'string') {
      await handle.writeFile(content, 'utf8')
    } else {
      for await (const block of content) await handle.writeFile(block, 'utf8')
      // Opening with wx applies umask; preserve the original session's permissions.
      if (options.mode !== undefined && process.platform !== 'win32') await handle.chmod(options.mode)
    }
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!code || !TRANSIENT_RENAME_CODES.has(code) || attempt >= RENAME_ATTEMPTS) throw error
      if (attempt === 0) {
        const target = await lstat(to).catch(() => null)
        if (target?.isDirectory()) throw error
      }
      await new Promise((done) => setTimeout(done, RENAME_BACKOFF_MS * (attempt + 1)))
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function renameSyncWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!code || !TRANSIENT_RENAME_CODES.has(code) || attempt >= SYNC_RENAME_ATTEMPTS) throw error
      if (attempt === 0) {
        let isDirectory = false
        try {
          isDirectory = lstatSync(to).isDirectory()
        } catch {
        }
        if (isDirectory) throw error
      }
      sleepSync(SYNC_RENAME_BACKOFF_MS * (attempt + 1))
    }
  }
}

export async function atomicWriteFile(file: string, content: string | AsyncIterable<string>, options: AtomicWriteOptions = {}): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeTemp(temp, content, options)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
  if (options.createOnly) {
    // 发布完整文件但不覆盖并发创建的同名目标。
    try {
      await link(temp, file)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!code || !['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EISDIR', 'EINVAL', 'EXDEV'].includes(code)) throw error
      // exFAT 等不支持硬链接。wx 失败时目标不属于我们，绝不进入清理分支。
      const handle = await open(file, 'wx', options.mode)
      try {
        try {
          await options.restrict?.(file)
          if (typeof content === 'string') await handle.writeFile(content, 'utf8')
          else await handle.writeFile(createReadStream(temp))
          if (options.durable) await handle.sync()
        } finally {
          await handle.close()
        }
      } catch (writeError) {
        await rm(file, { force: true }).catch(() => undefined)
        throw writeError
      }
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
    if (options.syncDir) await syncDirectory(file)
    return
  }
  try {
    await renameWithRetry(temp, file)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (options.strictReplace || !code || !RETRY_CODES.has(code)) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw error
    }
    const existing = await lstat(file).catch(() => null)
    if (!existing || existing.isDirectory()) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw error
    }
    const backup = `${file}.${randomUUID()}.bak`
    try {
      await renameWithRetry(file, backup)
    } catch {
      await rm(temp, { force: true }).catch(() => undefined)
      throw error
    }
    try {
      await renameWithRetry(temp, file)
    } catch (retryError) {
      await renameWithRetry(backup, file).catch(() => undefined)
      await rm(temp, { force: true }).catch(() => undefined)
      throw retryError
    }
    await rm(backup, { force: true }).catch(() => undefined)
  }
  if (options.syncDir) await syncDirectory(file)
}

export function atomicWriteFileSync(file: string, content: string, options: Pick<AtomicWriteOptions, 'durable'> = {}): void {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx', flush: options.durable })
    renameSyncWithRetry(temp, file)
  } catch (error) {
    try {
      rmSync(temp, { force: true })
    } catch {
    }
    throw error
  }
}

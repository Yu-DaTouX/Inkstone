import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { YAN_DIR } from '../paths'
import { pick } from '../../shared/ui-lang'

const version = '0.73.7'
const folder = 'cua-driver-rs-' + version + '-windows-x86_64'
const archiveHash = 'd8a984cfad3207abab60fdf80e14b9aeefb81f7676d6f71941611efa264abf7c'
const binaries = {
  'cua-driver.exe': '343d6e7667e2851e3c914c43bbdc9589220c9369e686665595c49f868e185042',
  'cua-driver-uia.exe': '66fe3ef9e929b5a608679d4c6590cbe49c16469708d8b4dfe9d52a15da802e8d'
}
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

async function verified(dir: string): Promise<boolean> {
  for (const [name, hash] of Object.entries(binaries)) {
    const bytes = await readFile(join(dir, name)).catch(() => null)
    if (!bytes || sha(bytes) !== hash) return false
  }
  return true
}

async function install(): Promise<string> {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Cua Driver requires Windows x64')
  const base = join(YAN_DIR, 'tools')
  const dest = join(base, folder)
  const exe = join(dest, 'cua-driver.exe')
  if (await verified(dest)) return exe
  await mkdir(base, { recursive: true })
  const stage = await mkdtemp(join(base, '.cua-'))
  try {
    const url = 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v' + version + '/' + folder + '.zip'
    const res = await fetch(url, { signal: AbortSignal.timeout(90_000) })
    if (!res.ok) throw new Error('Cua Driver HTTP ' + res.status)
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (sha(bytes) !== archiveHash) throw new Error('Cua Driver SHA-256 mismatch')
    const zip = join(stage, 'driver.zip')
    await writeFile(zip, bytes)
    const tar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    await promisify(execFile)(
      tar,
      [
        '-xf',
        zip,
        '-C',
        stage,
        ...[...Object.keys(binaries), 'LICENSE', 'THIRD_PARTY_NOTICES.md'].map((name) => folder + '/' + name)
      ],
      { windowsHide: true, timeout: 30_000 }
    )
    const from = join(stage, folder)
    if (!(await verified(from))) throw new Error('Cua Driver binary verification failed')
    try {
      await rename(from, dest)
    } catch (error) {
      if (await verified(dest)) return exe
      const existing = await lstat(dest).catch(() => null)
      if (!existing?.isDirectory()) throw error
      const quarantine = await mkdtemp(join(base, '.cua-invalid-'))
      const previous = join(quarantine, folder)
      await rename(dest, previous)
      try {
        await rename(from, dest)
      } catch (failure) {
        if (!(await verified(dest))) {
          await rename(previous, dest)
          throw failure
        }
      }
    }
    return exe
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined)
  }
}

let pending: Promise<string> | undefined
export function ensureCuaDriver(): Promise<string> {
  return (pending ??= install()
    .catch((error) => {
      throw new Error(
        pick('Cua 窗口驱动准备失败，未执行操作', 'Cua driver unavailable, no action taken') + ' (' + error.message + ')'
      )
    })
    .finally(() => {
      pending = undefined
    }))
}

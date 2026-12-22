import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

export type SessionFile = { path: string; mtimeMs: number; size: number; version: string }

// ctime 与 inode 一起比，同名替换、截断后恢复 mtime 的重写也会失效
export const versionOf = (st: { mtimeMs: number; size: number; ctimeMs: number; ino: number }): string => `${st.mtimeMs}:${st.size}:${st.ctimeMs}:${st.ino}`

export async function listSessionFiles(root: string): Promise<SessionFile[]> {
  const dirs = [root]
  try {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(join(root, entry.name))
    }
  } catch {
    return []
  }
  const perDir = await Promise.all(dirs.map(async (dir): Promise<SessionFile[]> => {
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return []
    }
    const found = await Promise.all(names.map(async (name): Promise<SessionFile[]> => {
      if (!name.endsWith('.jsonl')) return []
      const path = join(dir, name)
      try {
        const st = await stat(path)
        return st.isFile() ? [{ path, mtimeMs: st.mtimeMs, size: st.size, version: versionOf(st) }] : []
      } catch {
        return []
      }
    }))
    return found.flat()
  }))
  return perDir.flat()
}

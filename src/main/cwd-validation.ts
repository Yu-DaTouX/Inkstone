import { constants as fsConstants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pick } from '../shared/ui-lang'

export async function validateCwd(cwd: unknown): Promise<{ ok: true; cwd: string } | { ok: false; error: string }> {
  if (typeof cwd !== 'string' || !cwd.trim()) {
    return { ok: false, error: pick('工作目录不能为空', 'Working folder is required') }
  }
  const raw = cwd.trim()
  const absolute = resolve(raw)
  try {
    const info = await stat(absolute)
    if (!info.isDirectory()) {
      return { ok: false, error: pick(`工作目录不是文件夹：${raw}`, `Working folder is not a folder: ${raw}`) }
    }
    await access(absolute, fsConstants.R_OK)
    return { ok: true, cwd: absolute }
  } catch {
    return { ok: false, error: pick(`工作目录不存在或不可访问：${raw}`, `Working folder does not exist or is inaccessible: ${raw}`) }
  }
}

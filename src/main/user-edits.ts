import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { noteFileWritten } from './checkpoints'
import { USER_SESSION } from './file-edits'
import { captureSide } from './snapshots'

/** 用户在砚的编辑器里保存文件：记成用户写的，撤销时才不会算到正在跑的那一轮头上 */
export async function saveAsUser<T extends { status: string }>(cwd: string, path: string, save: () => Promise<T>): Promise<T> {
  const target = resolve(cwd, path)
  const before = captureSide(target)
  const result = await save()
  if (result.status === 'saved') {
    void noteFileWritten(cwd, USER_SESSION, { path: target, group: randomUUID(), before, after: captureSide(target) }).catch(() => undefined)
  }
  return result
}

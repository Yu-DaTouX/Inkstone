import type { RemoteDiffFile } from '@shared/remote-protocol'

/** no 是行号：删掉的行用旧行号，其余用新行号 */
export interface PatchLine { kind: 'add' | 'del' | 'hunk' | 'ctx'; text: string; no?: number }
export interface PatchFile { path: string; added: number; removed: number; lines: PatchLine[]; status?: string; omitted?: RemoteDiffFile['omitted'] }

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/

/** 把 git diff 按文件拆开；文件头只留路径 */
export function splitPatch(patch: string): PatchFile[] {
  const files: PatchFile[] = []
  let file: PatchFile | null = null
  // 进了 @@ 之后，「--- 」「+++ 」开头的是正文（删掉或新增了以 -- / ++ 开头的行），不是文件头
  let inHunk = false
  let old = 0
  let now = 0
  for (const raw of patch.replace(/\n$/, '').split('\n')) {
    const text = raw.replace(/\r$/, '')
    if (text.startsWith('diff --git ')) {
      const path = / b\/(.+?)"?$/.exec(text)?.[1] ?? text.slice(11)
      file = { path, added: 0, removed: 0, lines: [] }
      files.push(file)
      inHunk = false
      continue
    }
    if (!file) continue
    if (text.startsWith('@@')) {
      inHunk = true
      const at = HUNK.exec(text)
      old = Number(at?.[1] ?? 0)
      now = Number(at?.[2] ?? 0)
      const near = at?.[3] ?? ''
      if (near || file.lines.length) file.lines.push({ kind: 'hunk', text: near })
    } else if (!inHunk) {
      if (text.startsWith('Binary files ')) file.omitted = 'binary'
    } else if (text.startsWith('+')) {
      file.added++
      file.lines.push({ kind: 'add', text: text.slice(1), no: now++ })
    } else if (text.startsWith('-')) {
      file.removed++
      file.lines.push({ kind: 'del', text: text.slice(1), no: old++ })
    } else if (!text.startsWith('\\')) {
      file.lines.push({ kind: 'ctx', text: text.slice(1), no: now++ })
      old++
    }
  }
  return files
}

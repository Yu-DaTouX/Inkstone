export interface PatchLine { kind: 'add' | 'del' | 'hunk' | 'ctx'; text: string }
export interface PatchFile { path: string; added: number; removed: number; lines: PatchLine[] }

/** 把 git diff 按文件拆开；文件头只留路径 */
export function splitPatch(patch: string): PatchFile[] {
  const files: PatchFile[] = []
  let file: PatchFile | null = null
  // 进了 @@ 之后，「--- 」「+++ 」开头的是正文（删掉或新增了以 -- / ++ 开头的行），不是文件头
  let inHunk = false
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
      file.lines.push({ kind: 'hunk', text })
    } else if (!inHunk) {
      if (text.startsWith('Binary files ')) file.lines.push({ kind: 'hunk', text: '二进制文件' })
    } else if (text.startsWith('+')) {
      file.added++
      file.lines.push({ kind: 'add', text })
    } else if (text.startsWith('-')) {
      file.removed++
      file.lines.push({ kind: 'del', text })
    } else if (!text.startsWith('\\')) {
      file.lines.push({ kind: 'ctx', text })
    }
  }
  return files
}

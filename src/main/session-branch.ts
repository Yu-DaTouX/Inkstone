const HEAD_BYTES = 400
const ENTRY_HEAD = /^\{"type":"([A-Za-z_]+)","id":"([^"\\]+)","parentId":(?:null|"([^"\\]*)")/

export type BranchEntry = {
  [key: string]: unknown
  type?: string
  id?: string
  parentId?: string | null
  thinkingLevel?: unknown
  provider?: unknown
  modelId?: unknown
  message?: { role?: unknown; provider?: unknown; model?: unknown }
}

// 与 pi 恢复会话的规则一致：最后一条是叶子，沿 parentId 往回走，别的分支上的条目不算。
// needed 返回 false 的条目只带 type / id / parentId，免得解析整行。
export function* branchEntries(file: Buffer, needed: (type: string) => boolean): Generator<BranchEntry> {
  let wanted: string | undefined
  for (let end = file.length; end > 0;) {
    const start = file.lastIndexOf(10, end - 1) + 1
    const line = file.subarray(start, end)
    end = start - 1
    if (!line.length) continue
    const head = ENTRY_HEAD.exec(line.toString('utf8', 0, HEAD_BYTES))
    if (head && wanted !== undefined && head[2] !== wanted) continue
    let entry: BranchEntry
    if (!head || needed(head[1])) {
      try { entry = JSON.parse(line.toString('utf8')) as BranchEntry } catch { continue }
    } else entry = { type: head[1], id: head[2], parentId: head[3] ?? null }
    if (!entry || entry.type === 'session') continue
    if (wanted !== undefined && entry.id !== wanted) continue
    yield entry
    if (entry.parentId === null) break
    wanted = entry.parentId
  }
}

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  NESTED_REPO, addRecord, checkpointGone, editsUnreadable, holdsOwnData, isCheckpointableDir, previewCheckpoint, previewLosses, projectDir, projectPath,
  readIndex, restoreCheckpoint, serialized, shaOf, unarchivedPaths, type Index, type StoredRecord
} from './checkpoints'
import {
  UNKNOWN, USER_SESSION, applyFileEdits, gitOid, joinEdits, onDisk, pathKey, planFileEdits, readFileEdits, saveBlob, saveForUndo, willBeEmpty,
  type DiskFile, type EditChange, type FileEdit
} from './file-edits'
import { gitReadLimited, gitRun } from './git-service'
import type { CheckpointChange, CheckpointKept, CheckpointPreview, CheckpointRestoreResult, TurnUndoScope } from '../shared/checkpoints'
import { pick } from '../shared/ui-lang'

// 从「本轮改动」卡片撤销：只动这个会话这一轮改过、之后没人再动的文件，别的一概不碰。
// 依据是这一轮开头和结尾各一份存档，加上写文件工具记的账。

const MAX_LISTED = 200
const MAX_FILE_BYTES = 20 * 1024 * 1024
const READ_CONCURRENCY = 8
/** 命令和写文件几乎同时结束时，两边记的时刻会差一点 */
const CLOCK_SLACK_MS = 1_000

interface TreeFile {
  path: string
  mode: string
  oid: string
}

type Tree = Map<string, TreeFile>

interface ArchivedChange extends CheckpointChange {
  now: DiskFile
  target: TreeFile | null
}

interface TurnPlan {
  archived: ArchivedChange[]
  ignored: EditChange[]
  kept: CheckpointKept[]
}

async function readTree(dir: string, sha: string): Promise<Tree | null> {
  const listed = await gitRun(dir, ['--git-dir', join(dir, 'repo.git'), 'ls-tree', '-r', '-z', sha], { allowFailure: true, timeout: 60_000 })
  if (!listed.ok) return null
  const tree: Tree = new Map()
  for (const line of listed.stdout.split('\0')) {
    const match = /^(\d{6}) \w+ ([0-9a-f]{40})\t([\s\S]+)$/.exec(line)
    if (match && !match[3].includes('\uFFFD')) tree.set(pathKey(match[3]), { mode: match[1], oid: match[2], path: match[3] })
  }
  return tree
}

const isFile = (entry: TreeFile): boolean => entry.mode === '100644' || entry.mode === '100755'

/** 磁盘上现在的样子是不是存档里的那一份 */
function sameAs(now: DiskFile, entry: TreeFile | undefined): boolean {
  if (!entry) return now.state === null
  return !!now.bytes && isFile(entry) && gitOid(now.bytes) === entry.oid
}

/** 存档不进嵌套的 Git 仓库，也不存 .git 里的东西：那里面没有，不等于当时没有 */
function outsideArchive(path: string, ...trees: (Tree | null)[]): boolean {
  if (/(^|\/)\.git(\/|$)/i.test(path)) return true
  const key = pathKey(path)
  for (let end = key.indexOf('/'); end >= 0; end = key.indexOf('/', end + 1)) {
    if (trees.some((tree) => tree?.get(key.slice(0, end))?.mode === NESTED_REPO)) return true
  }
  return false
}

interface Claims {
  path: string
  writes: FileEdit[]
  commands: FileEdit[]
  later: boolean
  others: FileEdit[]
}

/** 命令期间变了的文件，如果那时别的会话正好写过它，就是那一笔写的，不是命令改的 */
function withoutEchoes(edits: readonly FileEdit[]): FileEdit[] {
  const writes = new Map<string, FileEdit[]>()
  for (const edit of edits) {
    if (edit.from !== undefined) continue
    const key = pathKey(edit.path)
    writes.set(key, [...(writes.get(key) ?? []), edit])
  }
  return edits.filter(({ from, at, path, session }) => from === undefined ||
    !writes.get(pathKey(path))?.some((write) => write.session !== session && write.at >= from - CLOCK_SLACK_MS && write.at <= at + CLOCK_SLACK_MS))
}

function claimsByPath(edits: readonly FileEdit[], record: StoredRecord, until: number): Map<string, Claims> {
  const claims = new Map<string, Claims>()
  for (const edit of withoutEchoes(edits.filter((item) => item.at >= (record.since ?? record.at)))) {
    const mine = edit.session === record.sessionKey
    if (mine && (edit.restore || edit.at < record.at)) continue
    const key = pathKey(edit.path)
    const entry = claims.get(key) ?? { path: edit.path, writes: [], commands: [], later: false, others: [] }
    if (!mine) entry.others.push(edit)
    else if (edit.at >= until) entry.later = true
    else (edit.from === undefined ? entry.writes : entry.commands).push(edit)
    claims.set(key, entry)
  }
  return claims
}

const byOthers = (edits: readonly FileEdit[]): 'other' | 'changed' => edits.some((edit) => edit.session !== USER_SESSION) ? 'other' : 'changed'

const NO_CLAIMS: Omit<Claims, 'path'> = { writes: [], commands: [], later: false, others: [] }

async function planTurn(cwd: string, dir: string, index: Index, record: StoredRecord, scope: TurnUndoScope): Promise<TurnPlan | null> {
  if (await holdsOwnData(cwd, dir)) return null
  const all = await readFileEdits(dir).catch(() => null)
  const start = await readTree(dir, record.sha)
  if (!all || !start) return null
  const next = index.records.find((r) => r.kind === 'turn' && r.sessionKey === record.sessionKey && r.at > record.at && shaOf(r))
  const until = Math.min(next?.at ?? Infinity, scope.until ?? Infinity)
  const end = record.ends?.findLast((item) => item.at < until)
  const final = end ? await readTree(dir, end.sha) : null
  if (end && !final) return null
  const claims = claimsByPath(all, record, until)
  const unarchived = unarchivedPaths(record)
  const inProject = (paths: readonly string[] = []): string[] => paths.flatMap((path) => projectPath(cwd, path) ?? [])
  const shown = new Map(inProject(scope.files).map((path) => [pathKey(path), path]))
  // 这段时间只有这个会话在跑，又跑过命令：开头和结尾之间的差别都算它的
  const ownsAll = !!end && !end.shared && !!end.commands

  const candidates = new Map(shown)
  for (const [key, { path, writes, commands }] of claims) if (writes.length || commands.length) candidates.set(key, path)
  if (final && end?.commands) {
    for (const key of new Set([...start.keys(), ...final.keys()])) {
      const before = start.get(key), after = final.get(key)
      if (before?.oid !== after?.oid && !candidates.has(key)) candidates.set(key, (after ?? before)!.path)
    }
  }

  const later = next && !end ? await readTree(dir, next.sha) : null
  // 开头那份没存全时，里面没有不等于当时没有：不能当成新建的去删
  const inArchive = (path: string): boolean => start.has(pathKey(path)) || (!record.partial && !unarchived(path) && !outsideArchive(path, start, final))
  const plan: TurnPlan = { archived: [], ignored: [], kept: [] }
  const blocked: ArchivedChange[] = []
  for (const [key, path] of candidates) {
    if (!inArchive(path)) continue
    const target = start.get(key)
    const now = await onDisk(cwd, path).catch((): DiskFile => ({ state: UNKNOWN }))
    if (sameAs(now, target)) continue
    const { writes, commands, later: laterTurn, others } = claims.get(key) ?? NO_CLAIMS
    const listed = shown.has(key) || writes.length > 0
    const last = writes.at(-1)
    const during = others.filter((edit) => edit.at <= (end?.done ?? end?.at ?? last?.at ?? Infinity))

    const verdict = ((): CheckpointKept['reason'] | 'undo' | 'skip' => {
      if (target?.mode === NESTED_REPO || final?.get(key)?.mode === NESTED_REPO) return ownsAll || commands.length ? 'unsaved' : 'skip'
      if (now.link || (target && !isFile(target))) return listed ? 'link' : 'skip'
      if (during.length) return listed || commands.length ? byOthers(during) : 'skip'
      // 写之前就和开头那份不一样，或者几次写接不上：中间有别的改动，撤了会一起丢
      const gap = (writes[0]?.oid !== undefined && writes[0].oid !== (target?.oid ?? null)) || joinEdits(writes) === 'changed'
      if (gap && !ownsAll && !commands.length) return end?.shared ? 'other' : 'changed'
      if (last && last.after !== UNKNOWN && last.after === now.state) return 'undo'
      const unmeasured = listed && (!last || last.after === UNKNOWN)
      if (final && sameAs(now, final.get(key))) {
        if (ownsAll || commands.length || unmeasured) return 'undo'
        return end?.shared ? 'unclear' : 'changed'
      }
      if (!final && unmeasured && !others.length && (!later || sameAs(now, later.get(key)))) return 'undo'
      if (now.dir && target && final && !final.has(key) && (ownsAll || commands.length)) return 'undo'
      if (!listed && !commands.length && !ownsAll) return 'skip'
      if (laterTurn) return 'later'
      return byOthers(others)
    })()
    if (verdict === 'skip') continue
    if (verdict !== 'undo') plan.kept.push({ path, reason: verdict })
    else (now.dir ? blocked : plan.archived).push({
      path, now: now.dir ? { state: null } : now, target: target ?? null,
      status: !target ? 'A' : now.state === null || now.dir ? 'D' : 'M',
      ...(listed ? {} : { command: true as const })
    })
  }
  // 文件被换成了同名的文件夹：里面都是这一轮新建的，删完才能放回原来的文件
  const removed = new Set(plan.archived.filter((change) => change.status === 'A').map((change) => pathKey(change.path)))
  for (const change of blocked) {
    if (await willBeEmpty(cwd, change.path, removed).catch(() => false)) plan.archived.push(change)
    else plan.kept.push({ path: change.path, reason: 'changed' })
  }

  // 回复里提到、却没进过存档的文件，多半是命令生成又被忽略的：说一声没有动它
  const mentioned = inProject(scope.mentioned).filter((path) => !candidates.has(pathKey(path)))
  for (const path of mentioned) {
    if (!inArchive(path) || start.has(pathKey(path)) || final?.has(pathKey(path))) continue
    if ((await onDisk(cwd, path).catch((): DiskFile => ({ state: UNKNOWN }))).state !== null) plan.kept.push({ path, reason: 'unsaved' })
  }
  const ignored = await planFileEdits({
    dir, cwd, until,
    edits: all.filter((edit) => edit.session === record.sessionKey && edit.at >= record.at && !edit.restore && edit.from === undefined && candidates.has(pathKey(edit.path))),
    archived: inArchive,
    shown: [...shown.values(), ...mentioned],
    others: (path) => byOthers(claims.get(pathKey(path))?.others ?? []) === 'other'
  })
  const byName = (a: { path: string }, b: { path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return { archived: plan.archived.sort(byName), ignored: ignored.changes, kept: [...plan.kept, ...ignored.kept].sort(byName) }
}

export function previewTurnUndo(cwd: string, recordId: string, sessionKey: string, scope: TurnUndoScope): Promise<CheckpointPreview> {
  // 整个项目文件夹都没了，只能整个恢复
  if (!isCheckpointableDir(cwd)) return previewCheckpoint(cwd, recordId, sessionKey)
  return serialized(projectDir(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd)
    const record = index.records.find((r) => r.id === recordId && r.sessionKey === sessionKey && r.kind === 'turn')
    if (!record || !shaOf(record)) return { ok: false, error: checkpointGone(), changes: [], total: 0 }
    const plan = await planTurn(cwd, dir, index, record, scope)
    if (!plan) return { ok: false, error: editsUnreadable(), changes: [], total: 0 }
    const changes: CheckpointChange[] = [...plan.ignored, ...plan.archived].map(({ path, status, ...rest }) => ({ path, status, ...('command' in rest && rest.command ? { command: true as const } : {}) }))
    return {
      ok: true, ...previewLosses(cwd, record),
      changes: changes.slice(0, MAX_LISTED), total: changes.length,
      ...(plan.kept.length ? { kept: plan.kept } : {})
    }
  })
}

/** 开头那份的内容另存出来，和被忽略的文件走同一条路写回去 */
async function targetOf(dir: string, change: ArchivedChange): Promise<EditChange | null> {
  const { path, status, now, target } = change
  if (now.state === UNKNOWN || (now.state !== null && !now.bytes)) return null
  if (!target) return { path, status, from: now.state, to: null }
  const bytes = await gitReadLimited(dir, ['--git-dir', join(dir, 'repo.git'), 'cat-file', 'blob', target.oid], { maxBytes: MAX_FILE_BYTES, timeout: 30_000, env: {} })
  if (!bytes || gitOid(bytes) !== target.oid) return null
  return { path, status, from: now.state, to: await saveBlob(dir, bytes), exec: target.mode === '100755' }
}

async function rollBack(cwd: string, dir: string, index: Index, source: StoredRecord, sessionKey: string, changes: EditChange[], kept: CheckpointKept[]): Promise<CheckpointRestoreResult> {
  if (!changes.length) return { ok: true, restored: 0, ...(kept.length ? { kept } : {}) }
  const stored = await saveForUndo(dir, cwd, changes).then(() => true, () => false)
  if (!stored) return { ok: false, error: pick('撤销前没能存下现在的内容，已取消，文件没有改动', 'Could not save the current contents first; canceled, files unchanged'), restored: 0 }
  const undo: StoredRecord = { id: randomUUID(), sessionKey, at: Date.now(), textHash: source.textHash, preview: source.preview, kind: 'restore', sha: source.sha, turnOnly: true }
  await addRecord(cwd, dir, index, undo)
  const undone = await applyFileEdits(dir, cwd, changes, { session: sessionKey, restore: undo.id })
  const left = [...kept, ...undone.kept]
  return { ok: true, undoId: undo.id, restored: undone.applied, ...(left.length ? { kept: left } : {}) }
}

export function undoTurn(cwd: string, recordId: string, sessionKey: string, scope: TurnUndoScope): Promise<CheckpointRestoreResult> {
  if (!isCheckpointableDir(cwd)) return restoreCheckpoint(cwd, recordId, sessionKey)
  return serialized(projectDir(cwd), async () => {
    const dir = projectDir(cwd)
    const index = await readIndex(dir, cwd, 'throw').catch(() => null)
    const record = index?.records.find((r) => r.id === recordId && r.sessionKey === sessionKey && r.kind === 'turn')
    if (!index || !record || !shaOf(record)) return { ok: false, error: checkpointGone(), restored: 0 }
    const plan = await planTurn(cwd, dir, index, record, scope)
    if (!plan) return { ok: false, error: editsUnreadable(), restored: 0 }
    const changes = [...plan.ignored]
    const kept = [...plan.kept]
    for (let i = 0; i < plan.archived.length; i += READ_CONCURRENCY) {
      const batch = plan.archived.slice(i, i + READ_CONCURRENCY)
      const sides = await Promise.all(batch.map((change) => targetOf(dir, change).catch(() => null)))
      sides.forEach((change, j) => { if (change) changes.push(change); else kept.push({ path: batch[j].path, reason: 'failed' }) })
    }
    return rollBack(cwd, dir, index, record, sessionKey, changes, kept)
  })
}

/** 把一次回退撤回来 */
export async function undoRestore(cwd: string, undoId: string, sessionKey: string): Promise<CheckpointRestoreResult> {
  const dir = projectDir(cwd)
  const known = existsSync(cwd) ? await readIndex(dir, cwd, 'throw').catch(() => null) : null
  if (!known?.records.find((r) => r.id === undoId)?.turnOnly) return restoreCheckpoint(cwd, undoId, sessionKey)
  return serialized(projectDir(cwd), async () => {
    const index = await readIndex(dir, cwd, 'throw').catch(() => null)
    const record = index?.records.find((r) => r.id === undoId && r.sessionKey === sessionKey)
    if (!index || !record) return { ok: false, error: checkpointGone(), restored: 0 }
    const all = await readFileEdits(dir).catch(() => null)
    if (!all) return { ok: false, error: editsUnreadable(), restored: 0 }
    const { changes, kept } = await planFileEdits({ dir, cwd, edits: all.filter((edit) => edit.restore === undoId), archived: () => false })
    return rollBack(cwd, dir, index, record, sessionKey, changes, kept)
  })
}

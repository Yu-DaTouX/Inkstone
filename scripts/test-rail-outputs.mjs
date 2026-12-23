import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { importTestBundle } from './lib/test-bundle.mjs'

async function load(rel) {
  return importTestBundle({ entryPoints: [fileURLToPath(new URL(rel, import.meta.url))] })
}

const rail = await load('../src/renderer/src/features/workbench/rail-data.ts')
const { outputCandidates, visibleOutputs, screenState, isScratchOutput, parseDismissed, addDismissed, dismissedStorageKey } = rail

const CWD = 'E:/work/app'
let seq = 0
const diff = (path, status) => ({ fileDiff: { path, status, added: 1, removed: status === 'created' ? 0 : 1, before: {}, after: {}, patch: '' } })
const call = (path, status, endedAt, extra = {}) => ({
  id: `c${++seq}`,
  name: 'write',
  args: { path },
  status: 'ok',
  details: diff(path, status),
  endedAt,
  ...extra
})
const assistant = (toolCalls, timestamp = 0) => ({ id: `m${++seq}`, role: 'assistant', text: '', toolCalls, timestamp })
const paths = (list) => list.map((item) => item.path)

{
  const messages = [
    assistant([
      call('E:/work/app/docs/new.md', 'created', 100),
      call('E:/work/app/src/existing.ts', 'modified', 110),
      call('E:/work/app/gone.md', 'created', 120),
      call('E:/work/app/later.md', 'created', 300)
    ]),
    assistant([call('E:/work/app/gone.md', 'deleted', 130), call('E:/work/app/docs/new.md', 'modified', 200)])
  ]
  assert.deepEqual(paths(outputCandidates(messages, CWD)), ['E:/work/app/later.md', 'E:/work/app/docs/new.md'], '只收本会话新建且仍在的文件，按时间最新在前')
}

{
  const messages = [assistant([call('docs/report.md', 'created', 100), call('later.md', 'created', 150), call('E:/work/app/DOCS/report.md', 'modified', 200)])]
  assert.deepEqual(outputCandidates(messages, CWD), [{ path: 'docs/report.md', at: 200 }, { path: 'later.md', at: 150 }], '产出列表按同一文件最近一次真正改动排序，保留原始路径')
  messages.push(assistant([call('E:/work/app/docs/report.md', 'deleted', 250)]))
  assert.deepEqual(paths(outputCandidates(messages, CWD)), ['later.md'], '换路径写法删除后，产出列表不残留旧文件')
}

{
  const batch = { id: 'acp-outputs', name: 'edit', status: 'ok', endedAt: 400, details: { antigravity: true, antigravityDiffs: [diff('batch-a.md', 'created').fileDiff, diff('batch-b.md', 'created').fileDiff] } }
  const outputs = outputCandidates([assistant([call('older.md', 'created', 300), batch])], CWD)
  assert.deepEqual(outputs.map(f => f.at), [400, 400, 300], '多文件回执各项沿用真实完成时间，不排在旧产出后面')
  assert.deepEqual(new Set(paths(outputs)), new Set(['batch-a.md', 'batch-b.md', 'older.md']))
}

{
  const excluded = [
    'E:/work/app/.tmp/probe.json',
    'E:/work/app/.local-docs/STATUS.md',
    'E:/work/app/node_modules/x/index.js',
    'E:/work/app/packages/a/node_modules/y.js',
    'E:/work/app/.git/COMMIT_EDITMSG',
    'E:/work/app/out/main.js',
    'E:/work/app/dist/app.js',
    'E:/work/app/build/icon.png',
    'E:/work/app/release/setup.exe',
    'E:/work/app/.claude/settings.local.json',
    'E:/work/app/debug.log',
    'E:/work/app/package-lock.json',
    'E:/work/app/pnpm-lock.yaml',
    'E:/work/app/yarn.lock',
    'E:/work/app/Cargo.lock',
    'C:/Users/me/AppData/Local/Temp/claude/abc/scratchpad/notes.md',
    'C:\\Users\\me\\AppData\\Local\\Temp\\draft.txt',
    '/tmp/scratch.txt',
    '/private/var/folders/xy/T/file.txt',
    'C:/Users/me/.claude/plans/plan.md',
    'D:/elsewhere/scratchpad/a.md'
  ]
  for (const path of excluded) assert.equal(isScratchOutput(path, CWD), true, `排除 ${path}`)
  const kept = [
    'E:/work/app/docs/report.md',
    'E:\\work\\app\\src\\feature.ts',
    'docs/relative.md',
    'D:/notes/summary.md',
    'D:/elsewhere/dist/bundle.js'
  ]
  for (const path of kept) assert.equal(isScratchOutput(path, CWD), false, `保留 ${path}`)
  const worktree = 'E:/repo/.claude/worktrees/topic'
  assert.equal(isScratchOutput('E:/repo/.claude/worktrees/topic/src/a.ts', worktree), false, 'cwd 本身在 .claude 下时只看 cwd 以内的相对路径')
  assert.equal(isScratchOutput('E:/repo/.claude/worktrees/topic/.claude/x.md', worktree), true)
  assert.equal(isScratchOutput('/tmp/project/a.md', '/tmp/project'), false, 'cwd 在临时目录时其中的文件保留')
  assert.equal(isScratchOutput('/tmp/elsewhere.md', '/home/me/project'), true)
}

{
  const messages = [
    assistant([
      call('E:/work/app/a.md', 'created', undefined),
      call('E:/work/app/b.md', 'created', undefined),
      call('E:/work/app/.tmp/c.md', 'created', 999),
      call('E:/work/app/node_modules/d.js', 'created', 999),
      { id: 'run', name: 'bash', status: 'ok', args: { command: 'node tool.mjs --request-file E:/work/app/req.json' } },
      call('E:/work/app/req.json', 'created', 50)
    ])
  ]
  assert.deepEqual(paths(outputCandidates(messages, CWD)), ['E:/work/app/b.md', 'E:/work/app/a.md'], '无时间戳时按出现顺序倒序；请求文件与草稿目录排除')
  assert.deepEqual(outputCandidates([], CWD), [])
  assert.deepEqual(paths(outputCandidates([assistant([call('C:/Users/me/AppData/Local/Temp/x.md', 'created', 5), call('D:/notes/n.md', 'created', 6)])], CWD)), ['D:/notes/n.md'], 'cwd 以外保留，临时目录排除')
}

{
  const pool = [
    { path: 'a.md', at: 3 },
    { path: 'b.md', at: 2 },
    { path: 'c.md', at: 1 },
    { path: 'd.md', at: 0 }
  ]
  assert.deepEqual(paths(visibleOutputs(pool, null, [])), ['a.md', 'b.md', 'c.md', 'd.md'], '非 git 或无桥时不过滤')
  assert.deepEqual(paths(visibleOutputs(pool, null, ['b.md'])), ['a.md', 'c.md', 'd.md'], '手动移除的条目不显示')
  const done = screenState(['a.md', 'b.md', 'c.md', 'd.md'], { ignored: ['c.md'], missing: ['d.md'] }, false)
  assert.deepEqual(paths(visibleOutputs(pool, done, [])), ['a.md', 'b.md'], 'git 忽略与已不存在的文件不显示')
  const pending = screenState(['a.md', 'b.md'], { ignored: [], missing: [] }, true)
  assert.deepEqual(paths(visibleOutputs(pool, pending, [])), ['a.md', 'b.md'], '筛查进行中时未筛过的新条目先不显示')
  const failed = screenState(['a.md', 'b.md', 'c.md', 'd.md'], { ignored: [], missing: [] }, false)
  assert.equal(visibleOutputs(pool, failed, []).length, 4, '筛查失败时不过滤')
}

{
  assert.ok(dismissedStorageKey('sess-1').endsWith('sess-1'), '移除记录按会话 id 分开')
  assert.notEqual(dismissedStorageKey('a'), dismissedStorageKey('b'))
  assert.deepEqual(parseDismissed(null), [])
  assert.deepEqual(parseDismissed('not json'), [])
  assert.deepEqual(parseDismissed(JSON.stringify(['a', 3, 'b'])), ['a', 'b'])
  assert.deepEqual(addDismissed(['a', 'b'], 'a'), ['b', 'a'])
  assert.equal(addDismissed(Array.from({ length: 250 }, (_, i) => `f${i}`), 'new').length, 200)
}

{
  const changes = await load('../src/renderer/src/features/session/turn-changes.ts')
  const process = await load('../src/renderer/src/features/session/turn-process.ts')
  const turns = await load('../src/shared/turns.ts')
  const edits = [
    call('src/money.js', 'modified', 100, { details: { fileDiff: { ...diff('src/money.js', 'modified').fileDiff, added: 35, removed: 6 } } }),
    call('src/money.js', 'modified', 200, { details: { fileDiff: { ...diff('src/money.js', 'modified').fileDiff, added: 35, removed: 5 } } })
  ]
  const actions = Array.from({ length: 13 }, (_, i) => ({ id: `read-${i}`, name: 'read', status: 'ok', args: { path: 'README.md' } }))
  const messages = [{ id: 'user-1', role: 'user', text: '修复精度', timestamp: 1 }, assistant([...edits, ...actions])]
  const turn = turns.groupIntoTurns(messages).find((turn) => turn.kind === 'assistant')
  const card = changes.collectTurnChanges(turn.tools, CWD)
  const totals = rail.sessionLineTotals(messages, CWD)
  assert.deepEqual([totals.added, totals.removed, totals.files], [70, 11, 1], '重复编辑累计变动，不使用工作树净差')
  assert.deepEqual([totals.added, totals.removed], [card.added, card.removed], '右栏与对话卡同源')
  assert.deepEqual(rail.railOperationCounts(messages), { turns: 1, steps: 15 }, '操作数不是 assistant 消息数')
  assert.equal(rail.railOperationCounts(messages).steps, process.processSummary(turn.segments).actions, '过程摘要与右栏操作数一致')
  const child = { id: 'child', name: 'read', parentToolCallId: edits[0].id, status: 'ok', args: {} }
  const todo = { id: 'todo', name: 'todo', status: 'ok', args: {} }
  const withHidden = [...messages, assistant([child, todo])]
  const hiddenTurn = turns.groupIntoTurns(withHidden).find((turn) => turn.kind === 'assistant')
  assert.equal(rail.railOperationCounts(withHidden).steps, process.processSummary(hiddenTurn.segments).actions, '嵌套调用与隐藏 todo 沿用过程摘要过滤')
  const secondTurn = [...messages, { id: 'user-2', role: 'user', text: '继续', timestamp: 2 }, assistant([call('new.js', 'created', 300)])]
  assert.deepEqual(rail.railOperationCounts(secondTurn), { turns: 2, steps: 16 })
  assert.equal(rail.sessionLineTotals(secondTurn, CWD).added, 71, '右栏为本会话所有回合卡之和')
  assert.deepEqual(rail.railOperationCounts([]), { turns: 0, steps: 0 })
  assert.equal(rail.sessionLineTotals([], CWD).files, 0, '无会话改动不借用工作树数字')
  const outside = [assistant([call('E:/other/out.md', 'created', 300)])]
  assert.equal(rail.sessionLineTotals(outside, CWD).files, 0, '项目外变动同样过滤')
  const running = [assistant([call('pending.md', 'created', 300, { status: 'running' })])]
  assert.equal(rail.sessionLineTotals(running, CWD).files, 0, '未完成的改动不提前计数')
  const estimated = [assistant([{ id: 'est', name: 'edit', status: 'ok', args: { path: 'notes.md', edits: [{ oldText: 'a', newText: 'b\nc' }] } }])]
  const nativeEdit = { id: 'native-edit', name: 'edit', status: 'ok', args: { path: 'notes.md' }, details: { diff: '-1 old\n+1 new' } }
  const mixedTurn = turns.groupIntoTurns([assistant([edits[0], nativeEdit])])[0]
  assert.deepEqual(process.turnChangeSet(mixedTurn, CWD)?.files.map(f => [f.path, f.added]), [['src/money.js', 35], ['notes.md', 1]], '有快照的编辑不遮住同轮其他文件的原生 diff')
  const sameFile = turns.groupIntoTurns([assistant([edits[0], { ...nativeEdit, args: { path: 'E:/work/app/SRC/money.js' } }])])[0]
  assert.deepEqual(process.turnChangeSet(sameFile, CWD)?.files.map(f => [f.path, f.added, f.removed]), [['src/money.js', 36, 7]], '同一文件的快照和原生差异跨路径写法只累计一次')
  for (const flags of [{ denied: true }, { cancelled: true }, { status: 'pending' }, { status: 'error' }]) {
    const skipped = turns.groupIntoTurns([assistant([edits[0], { ...nativeEdit, ...flags }])])[0]
    assert.deepEqual(process.turnChangeSet(skipped, CWD)?.files.map(f => f.path), ['src/money.js'], '被拒绝、取消、待执行或失败的调用不凭参数或原生回执补记改动')
  }
  const multiRoot = [
    { ...assistant([call('README.md', 'modified', 1)]), text: '第一份', sourceCwd: 'E:/one' },
    { id: 'other-project', role: 'user', text: '下一份' },
    { ...assistant([call('README.md', 'modified', 2)]), text: '第二份', sourceCwd: 'E:/two' }
  ]
  assert.deepEqual(rail.sessionLineTotals(multiRoot, CWD).entries.map(f => f.path), ['E:/one/README.md', 'E:/two/README.md'], '不同来源项目的同名文件各自保留正确的预览目标')
  const unchangedTurn = turns.groupIntoTurns([assistant([call('noop.md', 'unchanged', 301)])])[0]
  assert.equal(process.turnChangeSet(unchangedTurn, CWD), null, '已确认没有变化的快照不回退为推测的改动')
  const estimatedTurn = turns.groupIntoTurns(estimated).find((turn) => turn.kind === 'assistant')
  const estimatedCard = process.turnChangeSet(estimatedTurn, CWD)
  const estimatedRail = rail.sessionLineTotals(estimated, CWD)
  assert.ok(estimatedCard && estimatedCard.files.length === 1, '没有 diff 时对话卡退回估算')
  assert.deepEqual([estimatedRail.files, estimatedRail.added, estimatedRail.removed], [estimatedCard.files.length, estimatedCard.added, estimatedCard.removed], '估算时右栏与对话卡同源')
  const unknown = rail.sessionLineTotals([assistant([call('binary.png', 'modified', 300, { details: { fileDiff: { ...diff('binary.png', 'modified').fileDiff, added: -1, removed: -1 } } })])], CWD)
  const partial = rail.sessionLineTotals([...messages, secondTurn.at(-2), assistant([call('binary.png', 'modified', 301, { details: { fileDiff: { ...diff('binary.png', 'modified').fileDiff, added: -1, removed: -1 } } }), call('e:/WORK/app/src/MONEY.js', 'modified', 302)])], CWD)
  assert.deepEqual([partial.files, partial.added, partial.entries.map(f => [f.path, f.added, f.removed])], [2, -1, [['src/money.js', 71, 12], ['binary.png', null, null]]], '跨轮合并同一文件；无法计行的文件不抹掉其他文件的统计')
  assert.equal(unknown.added, -1)
  assert.equal(unknown.entries[0].added, null, '无法计行时不伪造零行数')
}

const screenModule = await load('../src/main/git-path-screen.ts')
const work = await mkdtemp(join(tmpdir(), 'inkstone-rail-outputs-'))
try {
  const repo = join(work, 'repo')
  const plain = join(work, 'plain')
  execFileSync('git', ['init', '-q', repo])
  await mkdir(plain, { recursive: true })
  await writeFile(join(repo, '.gitignore'), 'ignored.txt\ngen/\n')
  await writeFile(join(repo, 'ignored.txt'), 'x')
  await writeFile(join(repo, 'kept.txt'), 'x')
  await mkdir(join(repo, 'gen'), { recursive: true })
  await writeFile(join(repo, 'gen', 'out.md'), 'x')
  await writeFile(join(plain, 'note.md'), 'x')
  await writeFile(join(work, 'outside.md'), 'x')
  const outside = join(work, 'outside.md')
  const screened = await screenModule.screenPaths(repo, ['ignored.txt', 'kept.txt', 'missing.txt', join(repo, 'gen', 'out.md'), outside])
  assert.deepEqual([...screened.ignored].sort(), [join(repo, 'gen', 'out.md'), 'ignored.txt'].sort(), '一次 git check-ignore 批量标出忽略文件')
  assert.deepEqual(screened.missing, ['missing.txt'], '不存在的文件单独标出')

  const sub = join(repo, 'sub')
  execFileSync('git', ['init', '-q', sub])
  await writeFile(join(sub, 'a.txt'), 'x')
  execFileSync('git', ['add', 'a.txt'], { cwd: sub })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'a'], { cwd: sub })
  execFileSync('git', ['add', 'sub'], { cwd: repo, stdio: 'ignore' })
  const cards = await Promise.all([['kept.txt'], ['sub/a.txt'], ['ignored.txt'], ['kept.txt', 'gen/out.md'], ['ignored.txt', 'missing.txt']].map((paths) => screenModule.screenPaths(repo, paths)))
  assert.deepEqual(cards.map((card) => card.ignored), [[], [], ['ignored.txt'], ['gen/out.md'], ['ignored.txt']], '合并查询后各卡片只拿到自己的结果，子模块路径让 git 中止时不连累其他卡片')
  assert.deepEqual(cards.at(-1).missing, ['missing.txt'])

  const checks = []
  const batch = screenModule.createIgnoreBatcher(async (root, paths) => { checks.push([root, paths.length]); return { ignored: paths.filter((path) => path.startsWith('i')), fatal: false } }, 200)
  const began = Date.now()
  assert.deepEqual([...await batch('A', ['i0', 'k0'])], ['i0'])
  assert.ok(Date.now() - began < 150, '空闲时单次查询不等合并窗口')
  const burst = []
  for (let i = 1; i <= 20; i++) {
    burst.push(batch('A', [`i${i}`, 'k0']))
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  const other = await batch('B', ['i1'])
  assert.ok(other.has('i1'), '不同仓库互不等待')
  const results = await Promise.all(burst)
  assert.ok(results.every((found, i) => found.has(`i${i + 1}`) && !found.has('k0')))
  assert.ok(checks.filter(([root]) => root === 'A').length <= 5, `陆续到达的 20 次查询合并成少数几批：${JSON.stringify(checks)}`)
  const failing = screenModule.createIgnoreBatcher(async () => { throw new Error('git gone') }, 10)
  assert.equal((await failing('A', ['x'])).size, 0, '查询失败时按未忽略处理，不挂起')

  const nonGit = await screenModule.screenPaths(plain, ['note.md', 'gone.md'])
  assert.deepEqual(nonGit, { ignored: [], missing: ['gone.md'] }, '非 git 目录不按忽略过滤')
} finally {
  await rm(work, { recursive: true, force: true })
}


console.log('rail-outputs ok')

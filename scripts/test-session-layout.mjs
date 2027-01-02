import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const api = await compile('src/main/session-layout.ts', {
    plugins: [{ name: 'count-layout-paths', setup(build) {
      build.onResolve({ filter: /^\.\.\/shared\/session-path$/ }, () => ({ path: 'counter', namespace: 'paths' }))
      build.onLoad({ filter: /.*/, namespace: 'paths' }, () => ({
        resolveDir: process.cwd(),
        contents: `import { normalizeLayoutPath as normalize } from './src/shared/session-path'
          export function normalizeLayoutPath(path) { normalizeLayoutPath.calls++; return normalize(path) }
          normalizeLayoutPath.calls = 0`
      }))
    } }]
  })
  await runSessionLayoutTests(ok, api)
  const batch = Array.from({ length: 300 }, (_, i) => ({ id: `bulk-${i}`, path: `C:/sessions/${i}.jsonl`, cwd: 'C:/bulk', createdAt: 1 }))
  api.normalizeLayoutPath.calls = 0
  const listed = await api.decorateSessions(batch, [])
  ok(listed.every((row, i) => row.id === batch[i].id && row.scope === 'global'), '批量迁移保持原顺序与归属')
  ok(api.normalizeLayoutPath.calls <= batch.length * 5, `批量迁移不重复扫描已有路径（实际 ${api.normalizeLayoutPath.calls} 次）`)

  // 会话多过上限时，丢的只能是按文件夹推得出来的归属，不能是用户归档、置顶过的
  const many = Array.from({ length: 2100 }, (_, i) => ({ id: `many-${i}`, path: `C:/many/${i}.jsonl`, cwd: 'C:/many', createdAt: i + 1 }))
  const owner = [{ id: 'many', cwd: 'C:/many', name: '项目', archived: false, createdAt: 1, updatedAt: 1 }]
  await api.decorateSessions(many.slice(0, 1700), owner)
  await api.archiveSessionsBatch(many.slice(0, 1650).map((row) => row.id))
  await api.setSessionFlags({ sessionId: 'many-1660', sessionFile: many[1660].path, cwd: 'C:/many' }, { pinned: true })
  for (let i = 0; i < 3; i++) await api.decorateSessions(many, owner)
  const after = await api.decorateSessions(many, owner)
  const archived = after.filter((row) => row.archivedAt).length
  ok(archived === 1650 && after[1660].pinned, '会话超过 2000 个，反复列出后归档和置顶都还在', archived)
  ok((await api.getSessionLayout()).entries.length <= 2000, '能重新推出来的记录仍按上限清')
})

export async function runSessionLayoutTests(ok, api) {
  const project = (id, cwd) => ({
    id,
    cwd,
    name: id,
    archived: false,
    createdAt: 1,
    updatedAt: 1
  })
  const summary = (id, path, cwd) => ({
    id,
    path,
    cwd,
    title: id,
    named: false,
    createdAt: 10,
    updatedAt: 10,
    messageCount: 1
  })

  console.log('\n--- 项目/会话归属（SessionLayoutStore）---')
  const projects = [project('project-a', 'C:/work/app'), project('project-b', 'C:/work/other')]
  let decorated = await api.decorateSessions(
    [summary('session-a', 'C:/yan/sessions/a.jsonl', 'c:\\work\\app')],
    projects
  )
  ok(decorated[0].projectId === 'project-a' && decorated[0].scope === 'project', '旧会话按唯一 cwd 迁移到项目归属')
  ok(decorated[0].path === 'C:/yan/sessions/a.jsonl', '迁移只写语义索引，不改变 JSONL 物理路径')

  let document = await api.getSessionLayout()
  ok(document.version === 1 && document.entries.some((item) => item.sessionId === 'session-a'), '迁移记录持久化到 session-layout')

  const global = await api.rememberSession({
    sessionId: 'session-global',
    sessionFile: 'C:/yan/sessions/global.jsonl',
    cwd: 'C:/work/app',
    scope: 'global'
  })
  ok(global.scope === 'global' && !global.projectId, '全局会话不因 cwd 命中项目而被强行归属')

  const moved = await api.moveSessionLayout(
    { sessionId: 'session-global', sessionFile: global.sessionFile, cwd: global.cwd },
    'project-a'
  )
  ok(moved.projectId === 'project-a' && moved.scope === 'project', '移动会话只更新 projectId 和 scope')
  ok(moved.sessionFile === global.sessionFile && moved.moveHistory.length === 1, '移动保留物理路径并追加移动历史')

  decorated = await api.decorateSessions(
    [summary('session-conflict', 'C:/yan/sessions/conflict.jsonl', 'C:\\work\\app')],
    [project('project-a', 'C:/work/app'), project('project-duplicate', 'c:\\work\\app')]
  )
  ok(decorated[0].scope === 'pending', '多个同 cwd 项目保留 pending，不静默选择')
  ok(decorated[0].projectCandidates?.length === 2, 'pending 会话保留全部项目候选')

  await Promise.all([
    api.rememberSession({ sessionId: 'parallel-a', cwd: 'C:/a', scope: 'global' }),
    api.rememberSession({ sessionId: 'parallel-b', cwd: 'C:/b', scope: 'global' })
  ])
  document = await api.getSessionLayout()
  ok(
    document.entries.some((item) => item.sessionId === 'parallel-a') && document.entries.some((item) => item.sessionId === 'parallel-b'),
    '并发归属写入串行化，不丢任一会话记录'
  )

  const base = await api.rememberSession({ sessionId: 'flag-a', sessionFile: 'C:/yan/sessions/flag-a.jsonl', cwd: 'C:/work/app', projectId: 'project-a', scope: 'project' })
  ok(!base.archivedAt && !base.pinned, '新会话默认未归档、未置顶')
  const archived = await api.setSessionFlags({ sessionId: 'flag-a', sessionFile: base.sessionFile, cwd: base.cwd }, { archived: true })
  ok(archived.archivedAt > 0 && archived.projectId === 'project-a' && archived.scope === 'project', '归档只写标记，项目归属原样保留')
  const pinned = await api.setSessionFlags({ sessionId: 'flag-a', sessionFile: base.sessionFile, cwd: base.cwd }, { pinned: true })
  ok(pinned.pinned === true && pinned.archivedAt === archived.archivedAt, '置顶不改归档时间')
  const reopened = await api.rememberSession({ sessionId: 'flag-a', cwd: 'C:/work/app', projectId: 'project-a', scope: 'project' })
  ok(reopened.pinned === true && reopened.archivedAt === archived.archivedAt, '再次打开会话不会清掉归档与置顶')
  const movedFlag = await api.moveSessionLayout({ sessionId: 'flag-a', sessionFile: base.sessionFile, cwd: base.cwd }, 'project-b')
  ok(movedFlag.pinned === true && !!movedFlag.archivedAt, '移动到别的项目不会清掉归档与置顶')
  const back = await api.setSessionFlags({ sessionId: 'flag-a', sessionFile: base.sessionFile, cwd: base.cwd }, { archived: false, pinned: false })
  ok(!back.archivedAt && !back.pinned, '取消归档与置顶后标记清除')
  const projected = await api.decorateSessions([{ ...summary('flag-a', base.sessionFile, 'C:/work/app') }], projects)
  ok(projected[0].archivedAt === undefined && projected[0].pinned === undefined, '取消后列表投影里也没有这两个字段')

  await api.setSessionFlags({ sessionId: 'flag-a', sessionFile: base.sessionFile, cwd: base.cwd }, { pinned: true })
  await api.rememberSession({ sessionId: 'flag-b', cwd: 'C:/work/app', scope: 'global' })
  const n = await api.archiveSessionsBatch(['flag-a', 'flag-b', 'no-such'])
  ok(n === 2, '批量归档只计真正改变的条目（未知 id 跳过）')
  ok((await api.archiveSessionsBatch(['flag-b'])) === 0, '已归档的再批量归档不重复写入')
  const afterBatch = (await api.getSessionLayout()).entries.find((e) => e.sessionId === 'flag-a')
  ok(afterBatch.pinned === true && !!afterBatch.archivedAt, '批量归档不动其他标记')

  await api.setSessionFlags({ sessionId: 'flag-a', sessionFile: base.sessionFile, cwd: base.cwd }, { markedUnread: true })
  const migrated = await api.decorateSessions([
    summary('flag-b', base.sessionFile, base.cwd),
    summary('new-a', base.sessionFile.toUpperCase(), base.cwd),
    summary('new-a', 'C:/moved.jsonl', base.cwd),
    summary('flag-a', base.sessionFile, base.cwd),
    summary('new-c', 'C:/MOVED.jsonl', base.cwd)
  ], projects)
  ok(!migrated[0].pinned && migrated[1].pinned && migrated[1].markedUnread, 'ID 优先于同路径，路径冲突按原顺序取第一条')
  ok(migrated[2].archivedAt && !migrated[3].pinned && migrated[3].archivedAt && migrated[4].pinned, '同批迁移立即释放旧 ID 与旧路径，保留置顶归档')
}


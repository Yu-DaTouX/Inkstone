import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ProjectMemory } = await compile('src/main/memory/project-memory.ts')
  const base = await mkdtemp(join(tmpdir(), 'global-memory-'))
  const sessions = join(base, 'sessions')
  const root = join(base, 'memory')
  const path = id => join(root, createHash('sha256').update(id).digest('hex') + '.json')
  const opts = { root, sessions, resolveProject: async () => undefined }
  try {
    await mkdir(root); await mkdir(sessions)
    for (const project of ['A', 'B']) {
      const sessionId = 'session-' + project
      const source = { sessionId, cwd: project, file: sessionId + '.jsonl' }
      const rows = [
        { type: 'session', id: sessionId, cwd: project },
        { type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: project + ' 对应的原文' } },
        { type: 'message', id: 'sibling', parentId: null, message: { role: 'user', content: '不能跳到旁支' } },
        { type: 'message', id: 'a1', parentId: 'u1', message: { role: 'assistant', content: '已记录' } }
      ]
      await writeFile(join(sessions, source.file), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
      const items = [
        { id: project + 'note', kind: 'note', title: '同名note', text: project + 'note', updatedAt: 1, sessionId, source, entryId: 'a1', version: 1, pinned: true, anchors: [project] },
        { id: project + 'pref', kind: 'preference', scope: 'global', title: '同名pref', text: project + 'pref', updatedAt: 2, sessionId, source, entryId: 'a1', version: 1, pinned: false, anchors: [project] },
        { id: project + 'rule', kind: 'preference', title: '旧规则' + project, text: project + ' 部署必须走内网跳板', updatedAt: 3, sessionId, source, entryId: 'a1', version: 1, pinned: false, anchors: [project] },
        { id: project + 'episode', kind: 'episode', title: '同名episode', text: project + 'episode', updatedAt: 1, sessionId, source, entryId: 'a1', version: 1, pinned: false, anchors: [project] },
        { id: project + 'checkpoint', kind: 'checkpoint', title: '同名checkpoint', text: project + 'checkpoint', updatedAt: 1, sessionId, source, entryId: 'a1', version: 1, pinned: false, anchors: [project] }
      ]
      const old = { project, enabled: true, model: 'old/paid', day: new Date().toISOString().slice(0, 10), calls: 2, jobs: [{ due: 1 }], items }
      await writeFile(path(project), JSON.stringify(old))
    }
    const readonly = new ProjectMemory({ ...opts, readonly: true })
    const preview = await readonly.manage()
    ok(preview.items.length === 6 && !preview.enabled && (await readdir(root)).length === 2, '只读预览合并全部旧正式习惯并隐藏压缩/旧版摘要，不回写文件')
    ok(preview.items.filter(i => i.category === 'project').length === 4 && preview.items.filter(i => i.category === 'workflow').length === 2, '旧数据平滑归类到新三组（项目约定 / 做事方式）')
    const memory = new ProjectMemory(opts)
    const view = await memory.manage({ action: 'configure', enabled: true })
    ok(!view.pending && view.items.length === 6, '共享全部习惯条目，不重放旧队列也不展示旧摘要')
    const inspect = await memory.manage({ action: 'inspect', id: 'Bnote', version: 1 })
    ok(inspect.origin.entryId === 'u1' && inspect.origin.excerpt === 'B 对应的原文' && inspect.items.find(i => i.id === 'Bnote').sourceProjectId === 'B', '迁移保留项目、会话与关联原文，不误选文件相邻旁支')
    const ctx = await memory.begin('C', 'C', join(sessions, 'C.jsonl'), null, () => true)
    const list = await memory.use(ctx, { action: 'search' }, null)
    ok(!ctx.profile.includes('内网跳板') && !ctx.profile.includes('Bnote') && ctx.profile.includes('Bpref'), '没写范围的旧条目不带进别的项目，只有标为全局的才带', ctx.profile)
    const own = await new ProjectMemory({ ...opts, resolveProject: async cwd => cwd }).begin('A', 'A2', join(sessions, 'A2.jsonl'), null, () => true)
    ok(own.profile.includes('A 部署必须走内网跳板') && !own.profile.includes('B 部署'), '没写范围的旧条目仍带进自己的项目', own.profile)
    ok(!view.profile.includes('内网跳板') && view.items.find(i => i.id === 'Arule').scope === 'project', '设置页与常驻内容对旧条目的范围一致')
    ok(list.total === 6 && list.items.filter(i => i.pinned).length === 2, '其他项目直接搜索同名条目，均保留锁定状态且不返回旧摘要')
    for (const id of ['Anote', 'Bpref']) {
      const { item } = await memory.use(ctx, { action: 'read', id }, null)
      assert.equal(item.text, id)
      assert.ok(!('source' in item) && !('sourceCwd' in item))
    }
    await memory.manage({ action: 'forget', id: 'Bnote', version: 1 })
    const reopened = new ProjectMemory(opts)
    const left = (await reopened.manage()).items
    ok(left.length === 5 && !left.some(i => i.id === 'Bnote') && !(await readFile(path('B'), 'utf8')).includes('Bnote'), '重启不重复导入已遗忘条目，遗忘只删除这一条')
    {
      const book = path('inkstone:global-memory:v1')
      const before = JSON.parse(await readFile(book, 'utf8')).items.map(item => item.id)
      assert.ok(before.length)
      const { default: io } = await import('node:fs')
      const { syncBuiltinESMExports } = await import('node:module')
      const original = io.existsSync
      let injected = false
      io.existsSync = (file, ...args) => {
        if (!injected && file === book) {
          injected = true
          return false
        }
        return original(file, ...args)
      }
      syncBuiltinESMExports()
      try {
        await reopened.manage({ action: 'configure', enabled: false }).catch(() => undefined)
      } finally {
        io.existsSync = original
        syncBuiltinESMExports()
      }
      const after = JSON.parse(await readFile(book, 'utf8')).items.map(item => item.id)
      assert.deepEqual(after, before, '全局记忆文件探测假阴性时，改开关不能清空已有习惯')
    }

    await reopened.manage({ action: 'configure', enabled: false })
    await assert.rejects(memory.use(ctx, { action: 'search' }, null), /scope/)
    ok(!(await reopened.begin('A', 'session-A', join(sessions, 'session-A.jsonl'), null, () => true)), '关闭开关后，任意来源会话和存量授权均不能调用')
  } finally { await rm(base, { recursive: true, force: true }) }
})

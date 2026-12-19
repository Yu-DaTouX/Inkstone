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
  const opts = { root, sessions, resolveProject: async () => undefined, summarize: async () => { throw Error('Must not infer') } }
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
      const items = ['note', 'episode', 'checkpoint'].map(kind => ({
        id: project + kind, kind, title: '同名' + kind, text: project + kind, updatedAt: 1,
        sessionId, source, entryId: 'a1', version: 1, pinned: kind === 'note', anchors: [project]
      }))
      const old = { project, enabled: true, model: 'old/paid', day: new Date().toISOString().slice(0, 10), calls: 2, jobs: [{due: 1}], items }
      await writeFile(path(project), JSON.stringify(old))
    }
    const readonly = new ProjectMemory({ ...opts, readonly: true })
    const preview = await readonly.manage()
    ok(preview.items.length === 6 && !preview.enabled && !preview.model && (await readdir(root)).length === 2, '只读预览合并所有旧记录，不回写或沿用项目级付费授权')
    const memory = new ProjectMemory(opts)
    const view = await memory.manage({action:'configure', enabled:true, model:''})
    ok(view.callsToday === 4 && !view.pending && !view.model && view.items.length === 6, '共享全部笔记和摘要，汇总当日用量，不重放旧队列')
    const inspect = await memory.manage({action:'inspect', id:'Bnote', version:1})
    ok(inspect.origin.entryId === 'u1' && inspect.origin.excerpt === 'B 对应的原文' && inspect.items.find(i=>i.id==='Bnote').sourceProjectId === 'B', '迁移保留项目、会话与关联原文，不误选文件相邻旁支')
    const ctx = await memory.begin('C', 'C', join(sessions, 'C.jsonl'), null, () => true)
    const list = await memory.use(ctx, {action:'search'}, null)
    ok(list.total === 6 && list.items.filter(i=>i.pinned).length === 2, '其他项目直接搜索同名条目，均保留锁定状态')
    ok(list.items.every(i=>i.sourceProject===i.id[0] && !i.sameWorkspace), '召回目录标记来源项目及当前工作区是否相同')
    for (const id of ['Anote','Bepisode','Acheckpoint']) {
      const {item} = await memory.use(ctx, {action:'read',id}, null)
      assert.equal(item.text, id)
      assert.equal(item.sourceProject, id[0])
      assert.ok(!('source' in item) && !('sourceCwd' in item))
    }
    await memory.manage({action:'forget', id:'Bnote', version:1})
    const reopened = new ProjectMemory(opts)
    ok((await reopened.manage()).items.every(i=>i.sessionId==='session-A') && !(await readFile(path('B'),'utf8')).includes('Bnote'), '重启不重复导入已遗忘条目，未遗忘项目仍在')
    await reopened.manage({action:'configure',enabled:false,model:''})
    await assert.rejects(memory.use(ctx,{action:'search'},null),/scope/)
    ok(!(await reopened.begin('A','session-A',join(sessions,'session-A.jsonl'),null,()=>true)), '关闭全局开关后，任意来源会话和存量授权均不能调用')
  } finally { await rm(base,{recursive:true,force:true}) }
})

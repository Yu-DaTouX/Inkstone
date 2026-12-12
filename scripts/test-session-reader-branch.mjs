import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

await withTestDir('yan-reader-branch-', async (dir) => {
  const line = (x) => JSON.stringify(x) + '\n'
  const head = line({ type: 'session', version: 3, id: 'branch-session', cwd: 'C:/synthetic' })
  const msg = (id, parentId, role, text) => line({ type: 'message', id, parentId, message: { role, content: [{ type: 'text', text }] } })
  const texts = (result) => result.messages.map((m) => m.text)
  const moduleFile = join(dir, 'reader.mjs')
  await build({ stdin: { contents: "export { readSessionMessages, leafBranch } from './src/main/session-reader'", resolveDir: process.cwd(), sourcefile: 'reader-branch.ts', loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', outfile: moduleFile })
  const { readSessionMessages, leafBranch } = await import(pathToFileURL(moduleFile))

  const branched = join(dir, 'branched.jsonl')
  await writeFile(branched, head +
    msg('u1', null, 'user', '第一句') +
    msg('a1', 'u1', 'assistant', '回复一') +
    msg('u2a', 'a1', 'user', '第二句 A') +
    msg('a2a', 'u2a', 'assistant', '回复 A') +
    msg('u2b', 'a1', 'user', '第二句 B') +
    msg('a2b', 'u2b', 'assistant', '回复 B') +
    line({ type: 'model_change', id: 'mc', parentId: 'a2b', provider: 'fake', modelId: 'm' }) +
    line({ type: 'custom', customType: 'codemode-store', data: { id: 'nested', parentId: 'u2a', text: 'x'.repeat(5000) }, id: 'store', parentId: 'mc', timestamp: '2026-12-03T00:00:00.000Z' }) +
    msg('u3', 'store', 'user', '第三句'))
  const result = await readSessionMessages(branched)
  assert.deepEqual(texts(result), ['第一句', '回复一', '第二句 B', '回复 B', '第三句'], '只读当前叶子所在分支')
  assert.deepEqual(result.messages.map((m) => m.entryId), ['u1', 'a1', 'u2b', 'a2b', 'u3'])
  assert.deepEqual(texts(await readSessionMessages(branched, { leafId: 'a2a' })), ['第一句', '回复一', '第二句 A', '回复 A'], '原生叶子读旧支，不复用磁盘默认分支的缓存')
  assert.deepEqual(texts(await readSessionMessages(branched, { leafId: null })), [], '原生叶子为空时不回退到文件末尾')
  assert.equal(await readSessionMessages(branched, { leafId: 'missing' }), null, '尚未落盘的叶子允许调用方回退到 RPC')
  assert.deepEqual(texts(await readSessionMessages(branched)), texts(result), '显式读取不污染默认叶子缓存')

  const backToA = join(dir, 'back-to-a.jsonl')
  await writeFile(backToA, head +
    msg('u1', null, 'user', '第一句') +
    msg('u2a', 'u1', 'user', '第二句 A') +
    msg('u2b', 'u1', 'user', '第二句 B') +
    msg('u3a', 'u2a', 'user', '接在 A 后'))
  assert.deepEqual(texts(await readSessionMessages(backToA)), ['第一句', '第二句 A', '接在 A 后'], '叶子回到旧分支时只显示旧分支')

  for (const summary of ['A 的摘要', '']) {
    const file = join(dir, summary ? 'compact.jsonl' : 'boundary-only.jsonl')
    await writeFile(file, head +
      msg('u1', null, 'user', '第一句') +
      msg('a1', 'u1', 'assistant', '回复一') +
      msg('u2a', 'a1', 'user', '分支 A') +
      line({ type: 'compaction', id: 'cp', parentId: 'u2a', summary, firstKeptEntryId: 'a1', timestamp: 12345 }) +
      msg('u3a', 'cp', 'user', '压缩后') +
      msg('u2b', 'a1', 'user', '分支 B'))
    const current = await readSessionMessages(file)
    assert.deepEqual(texts(current), ['第一句', '回复一', '分支 B'])
    assert.equal(current.contextFrom, undefined, '默认叶不能继承其他分支的压缩边界')
    assert.equal(current.compaction, undefined)
    const a = await readSessionMessages(file, { leafId: 'u3a' })
    assert.deepEqual(a.contextFrom, { firstKeptEntryId: 'a1', compactedAt: 12345 }, '在所属分支保留压缩边界，即使旧记录没有摘要')
    assert.equal(a.compaction?.firstPostEntryId, summary ? 'u3a' : undefined)
    assert.equal((await readSessionMessages(file, { leafId: 'u2b' })).contextFrom, undefined)
    assert.equal((await readSessionMessages(file)).contextFrom, undefined)
  }

  const legacy = join(dir, 'legacy.jsonl')
  await writeFile(legacy, head +
    line({ type: 'message', id: 'x1', message: { role: 'user', content: [{ type: 'text', text: '旧格式一' }] } }) +
    line({ type: 'message', id: 'x2', message: { role: 'user', content: [{ type: 'text', text: '旧格式二' }] } }))
  assert.deepEqual(texts(await readSessionMessages(legacy)), ['旧格式一', '旧格式二'], '没有 parentId 的旧文件全部保留')

  const staleTitle = join(dir, 'stale-title.jsonl')
  await writeFile(staleTitle, head +
    msg('u1', null, 'user', '第一句') +
    msg('a1', 'u1', 'assistant', '回复一') +
    msg('u2', 'a1', 'user', '第二句') +
    line({ type: 'session_info', id: 'info', parentId: 'a1', name: '另一个进程写的标题' }))
  assert.deepEqual(texts(await readSessionMessages(staleTitle)), ['第一句', '回复一', '第二句'], '末尾元数据条目的父节点过时时不藏掉最新消息')

  assert.deepEqual(leafBranch([{ id: 'a', parentId: null, value: 1 }, { id: 'b', parentId: 'a', value: 2 }, { id: 'c', parentId: 'a' }]).map((e) => e.id), ['a'], '叶子是非消息条目时沿它的父链走')
  assert.deepEqual(leafBranch([{ id: 'a', parentId: 'b', value: 1 }, { id: 'b', parentId: 'a', value: 2 }]).map((e) => e.id), ['a', 'b'], '父链成环时不死循环')
  console.log('test-session-reader-branch 通过')
})

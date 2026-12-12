#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createTestReport } from './lib/test-report.mjs'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importTestFile } from './lib/test-bundle.mjs'

const { report, check } = createTestReport()
const root = await mkdtemp(join(tmpdir(), 'yan-preview-drafts-'))
const sourceOf = (relative) => fileURLToPath(new URL(relative, import.meta.url)).replaceAll('\\', '/')
const outfile = join(root, 'preview-drafts.mjs')
const d = await importTestFile(sourceOf('../src/renderer/src/features/preview/preview-drafts.ts'), outfile)
const { previewDraftStore } = await importTestFile(sourceOf('../src/renderer/src/features/preview/preview-draft-store.ts'), join(root, 'preview-store.mjs'))

const A = 'C:/p/a.md'
const B = 'C:/p/b.md'
const edited = (drafts, abs, text) => d.patchDraft(drafts, abs, (value) => ({ ...value, text }))

await check('A 有未保存草稿时为 B 建草稿不影响 A', () => {
  let drafts = d.putDraft(d.EMPTY_PREVIEW_DRAFTS, d.loadedDraft(A, 'a0', 'h1'))
  drafts = edited(drafts, A, 'a1')
  const before = drafts.get(A)
  drafts = d.putDraft(drafts, d.loadedDraft(B, 'b0', 'h2'))
  assert.equal(drafts.get(A), before)
  assert.equal(drafts.get(A).text, 'a1')
  assert.equal(drafts.get(B).text, 'b0')
})

await check('对 A 的异步结果在当前激活 B 时仍只写 A', () => {
  let drafts = d.putDraft(d.EMPTY_PREVIEW_DRAFTS, d.loadedDraft(A, 'a0', 'h1'))
  drafts = d.putDraft(drafts, d.loadedDraft(B, 'b0', 'h2'))
  drafts = edited(drafts, A, 'a1')
  const bBefore = drafts.get(B)
  drafts = d.patchDraft(drafts, A, (value) => ({ ...value, original: 'a1', hash: 'h3', saving: false }))
  assert.equal(drafts.get(B), bBefore)
  assert.equal(drafts.get(A).original, 'a1')
  assert.equal(d.draftIsDirty(drafts.get(A)), false)
})

await check('对不存在的草稿打补丁不会凭空创建', () => {
  const drafts = d.patchDraft(d.EMPTY_PREVIEW_DRAFTS, A, (value) => ({ ...value, saving: true }))
  assert.equal(drafts.size, 0)
  assert.equal(drafts, d.EMPTY_PREVIEW_DRAFTS)
})

await check('关闭干净的标签会丢草稿，脏的保留', () => {
  let drafts = d.putDraft(d.EMPTY_PREVIEW_DRAFTS, d.loadedDraft(A, 'a0', 'h1'))
  drafts = d.putDraft(drafts, d.loadedDraft(B, 'b0', 'h2'))
  drafts = edited(drafts, A, 'a1')
  const pruned = d.dropCleanDrafts(drafts, () => false)
  assert.equal(pruned.has(A), true)
  assert.equal(pruned.has(B), false)
  assert.equal(pruned.get(A).text, 'a1')
})

await check('仍打开的标签保留干净草稿', () => {
  const drafts = d.putDraft(d.EMPTY_PREVIEW_DRAFTS, d.loadedDraft(B, 'b0', 'h2'))
  assert.equal(d.dropCleanDrafts(drafts, (abs) => abs === B), drafts)
})

await check('列出所有未保存路径', () => {
  let drafts = d.putDraft(d.EMPTY_PREVIEW_DRAFTS, d.loadedDraft(B, 'b0', 'h2'))
  drafts = d.putDraft(drafts, d.loadedDraft(A, 'a0', 'h1'))
  assert.deepEqual(d.unsavedDraftPaths(drafts), [])
  drafts = edited(drafts, B, 'b1')
  drafts = edited(drafts, A, 'a1')
  assert.deepEqual(d.unsavedDraftPaths(drafts), [A, B])
  drafts = d.dropDraft(drafts, A)
  assert.deepEqual(d.unsavedDraftPaths(drafts), [B])
})

await check('放弃只丢当前文件的草稿', () => {
  let drafts = d.putDraft(d.EMPTY_PREVIEW_DRAFTS, d.loadedDraft(A, 'a0', 'h1'))
  drafts = edited(d.putDraft(drafts, d.loadedDraft(B, 'b0', 'h2')), B, 'b1')
  drafts = d.dropDraft(drafts, A)
  assert.equal(drafts.has(A), false)
  assert.equal(drafts.get(B).text, 'b1')
})

await check('保存失败按原因归类：守卫拒绝、权限、其他带原文', () => {
  assert.deepEqual(d.draftSaveFailure('denied'), { kind: 'denied' })
  assert.deepEqual(d.draftSaveFailure('failed', "EPERM: operation not permitted, open 'C:/p/a.json'"), { kind: 'permission', detail: "EPERM: operation not permitted, open 'C:/p/a.json'" })
  assert.equal(d.draftSaveFailure('failed', 'EACCES: permission denied').kind, 'permission')
  assert.deepEqual(d.draftSaveFailure('failed', '保存时目标目录已不可用'), { kind: 'other', detail: '保存时目标目录已不可用' })
  assert.deepEqual(d.draftSaveFailure('failed', '  '), { kind: 'other', detail: undefined })
  assert.deepEqual(d.draftSaveFailure('failed'), { kind: 'other', detail: undefined })
})

await check('内联栏卸载/重开保留脏稿和原始哈希；同一路径不同归属隔离且不误报已保存', () => {
  const reports = []
  globalThis.window = { yan: { reportUnsavedFiles: async (paths) => reports.push(paths) } }
  try {
    const first = previewDraftStore('one')
    const hide = first.subscribe(() => {})
    first.update((drafts) => d.putDraft(drafts, d.loadedDraft(A, 'disk', 'hash')))
    first.update((drafts) => d.putDraft(drafts, d.loadedDraft(B, 'clean', 'other')))
    first.update((drafts) => edited(drafts, A, 'local'))
    hide()
    const other = previewDraftStore('two')
    const closeOther = other.subscribe(() => {})
    assert.equal(other.getSnapshot().size, 0)
    other.update((drafts) => edited(d.putDraft(drafts, d.loadedDraft(A, 'disk', 'hash')), A, 'other edit'))
    const remount = previewDraftStore('one')
    const close = remount.subscribe(() => {})
    assert.equal(remount.getSnapshot().get(A).text, 'local')
    assert.equal(remount.getSnapshot().get(A).hash, 'hash')
    assert.equal(remount.getSnapshot().has(B), false)
    remount.update((drafts) => d.dropDraft(drafts, A))
    close()
    assert.deepEqual(reports, [[A]])
    other.update((drafts) => d.dropDraft(drafts, A))
    closeOther()
    assert.deepEqual(reports, [[A], []])
  } finally {
    delete globalThis.window
  }
})

await check('保存跨卸载：成功释放；失败和发送后继续输入的内容不消失', () => {
  for (const mode of ['saved', 'failure', 'edited-while-saving']) {
    const store = previewDraftStore(mode)
    const unmount = store.subscribe(() => {})
    store.update((drafts) => d.putDraft(drafts, { ...d.loadedDraft(A, 'disk', 'hash'), text: 'sent', saving: true }))
    if (mode === 'edited-while-saving') store.update((drafts) => edited(drafts, A, 'disk'))
    unmount()
    assert.deepEqual(d.unsavedDraftPaths(store.getSnapshot()), [A])
    const remount = previewDraftStore(mode)
    store.update((drafts) => d.patchDraft(drafts, A, (v) => mode === 'failure'
      ? { ...v, saving: false, failed: true }
      : { ...v, saving: false, original: 'sent', hash: 'h2' }))
    if (mode === 'saved') assert.equal(remount.getSnapshot().size, 0)
    else {
      const current = remount.getSnapshot().get(A)
      assert.equal(current.text, mode === 'failure' ? 'sent' : 'disk')
      assert.equal(d.draftIsDirty(current), true)
      remount.update((drafts) => d.dropDraft(drafts, A))
    }
  }
})

process.stdout.write(`\n${report.pass} 通过，${report.fail} 失败\n`)
if (report.fail || report.pass === 0) process.exitCode = 1

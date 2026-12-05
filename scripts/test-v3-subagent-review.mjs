#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createTestReport, testGroup as group } from './lib/test-report.mjs'
import { bundleRendererTestEntry, rendererStubPlugin, writeRendererShims, RENDERER_TEST_DEFINES } from './lib/renderer-test-bundle.mjs'
import { REACT_SHIM_CORE, makeHookRuntime, collect } from './lib/v3-test-renderer.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, normalize } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const __EXTRA = {'Collapsible': 'export function Collapsible(p){ return p.children ?? null }', 'CollapsibleHeader': 'export function CollapsibleHeader(p){ return p.children ?? null }', 'CollapsiblePanel': 'export function CollapsiblePanel(p){ return p.children ?? null }', 'DiffStat': 'export function DiffStat(){ return null }', 'DialogFooter': 'export function DialogFooter(p){ return p.children ?? null }', 'FindBar': 'export function FindBar(){ return null }', 'ListRow': 'export function ListRow(p){ return p.children ?? null }', 'Spinner': 'export function Spinner(){ return null }'}
function __patch(key, src){ if (!/[\\/]ui[\\/]index\.ts$/.test(key)) return src; let out = src; for (const [n, code] of Object.entries(__EXTRA)) { if (!new RegExp('export (function|const|class) '+n+'\\b').test(out) && !new RegExp('export \\{[^}]*\\b'+n+'\\b').test(out)) out += '\n' + code } return out }

const posix = (p) => p.replace(/\\/g, '/')
const abs = (rel) => normalize(resolve(ROOT, rel))

const { report: reportCounts, ok } = createTestReport()
const REACT_SHIM = `${REACT_SHIM_CORE}export function useMemo(fn) { return fn() }
export function useCallback(fn) { return fn }
export function useSyncExternalStore(_sub, getSnapshot) { return getSnapshot() }
export function useDebugValue() {}
export function createElement(type, props, ...children) { const out = props ? { ...props } : {}; if (children.length) out.children = children.length === 1 ? children[0] : children; return { type, props: out } }
export function isValidElement(el) { return !!el && typeof el === 'object' && 'type' in el && 'props' in el }
export default { Fragment, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useSyncExternalStore, useDebugValue, useId, createElement, forwardRef, memo, isValidElement }
`

function installGlobals() {
  globalThis.window = {
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {}
  }
  globalThis.requestAnimationFrame = (fn) => { try { fn(0) } catch { } return 0 }
  globalThis.cancelAnimationFrame = () => {}
}

const byTestId = (tree, id) => collect(tree, (el) => el.props && el.props['data-testid'] === id)
const flattenText = (node) => {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenText).join('')
  if (node && typeof node === 'object' && node.props) return flattenText(node.props.children)
  return ''
}
const textOf = (el) => (typeof el?.props?.children === 'string' ? el.props.children : '')

const UI_STUB = `const h = (type, props) => ({ type, props: props || {} })
export function Button(props) { return h('button', { 'data-testid': props['data-testid'], 'data-disabled': props.isDisabled ? '1' : undefined, 'data-pending': props.isPending ? '1' : undefined, onClick: props.onPress, children: props.children }) }
export function IconButton() { return null }
export function Notice(props) { return h('div', { 'data-testid': props['data-testid'], role: props.tone === 'fail' ? 'alert' : 'status', children: props.children }) }
export function Dialog(props) { return h('div', { 'data-testid': props['data-testid'], children: [props.title, props.children] }) }
export function Modal(props) { return h('div', { children: props.children }) }
export function ModalOverlay(props) { return h('div', { 'data-open': props.isOpen ? '1' : '0', children: props.children }) }
`

const I18N_STUB = `export function useT() { return (k, vars) => vars ? k + JSON.stringify(vars) : String(k) }
export function useI18n() { return { lang: 'zh-CN', t: (k) => String(k) } }
export function translate(_l, k) { return String(k) }
`

const DIFF_STUB = `const h = (type, props) => ({ type, props: props || {} })
export function DiffView(props) { return h('div', { 'data-testid': 'diff-stub', 'data-bytes': String((props.patch || '').length), children: props.patch }) }
`

async function buildBundle(outdir) {
  const shims = await writeRendererShims(outdir, REACT_SHIM)
  const paths = {
    'src/renderer/src/ui/index.ts': UI_STUB,
    'src/renderer/src/i18n/index.tsx': I18N_STUB,
    'src/renderer/src/features/diff/index.ts': DIFF_STUB
  }
  const plugin = rendererStubPlugin({ name: 'v3-subagent-review-stubs', root: ROOT, paths, patch: __patch })
  const entrySource = [
    `export { SubagentReview } from '${posix(abs('src/renderer/src/features/session/SubagentReview.tsx'))}'`,
    `export { subagentReviewGate, loadSubagentPatch } from '${posix(abs('src/renderer/src/features/session/subagent-review.ts'))}'`
  ].join('\n')
  return bundleRendererTestEntry(join(outdir, 'entry.ts'), entrySource, join(outdir, 'bundle.mjs'), plugin, {
    define: RENDERER_TEST_DEFINES,
    alias: { react: shims.react, 'react/jsx-runtime': shims.jsx, 'react/jsx-dev-runtime': shims.jsx }
  })
}

const PATCH = '/data/subagents/sub-42.patch'

const run = (over = {}) => ({
  id: 'sub-42',
  task: '补齐 PKCE 单元测试',
  cwd: '/p',
  isolation: 'worktree',
  status: 'done',
  startedAt: 1_000,
  endedAt: 2_000,
  transcript: [],
  review: 'pending',
  diff: { files: 3, additions: 10, deletions: 2, paths: ['src/a.ts'], truncated: false, patchPath: PATCH },
  ...over
})

let lib
let rt
const tick = () => new Promise((r) => setTimeout(r, 0))

async function main() {
  installGlobals()
  const outdir = await mkdtemp(join(tmpdir(), 'yan-v3-subagent-review-'))
  let bundle
  try {
    bundle = await import(pathToFileURL(await buildBundle(outdir)).href)
  } catch (err) {
    process.stderr.write(`\n[bundle 失败] ${err && err.stack ? err.stack : err}\n`)
    await rm(outdir, { recursive: true, force: true })
    process.exit(1)
  }
  lib = bundle
  rt = makeHookRuntime()
  globalThis.__V3_HOOKS = rt

  group('处置闸门：只认隔离 worktree 的终态待审阅结果')
  {
    const g = lib.subagentReviewGate(run())
    ok(g.canReview && g.canPatch && g.canDiscard && g.blocked === null, 'worktree + pending + 补丁：可查看 / 采纳 / 放弃', g)

    const conflict = lib.subagentReviewGate(run({ review: 'conflict' }))
    ok(conflict.canReview && conflict.canPatch, 'conflict 同样可处置（后端保留工作树）', conflict)

    for (const iso of ['controlled-cwd', 'shared-cwd']) {
      const c = lib.subagentReviewGate(run({ isolation: iso }))
      ok(!c.canReview && !c.canPatch && !c.canDiscard && c.blocked === 'not-worktree', `${iso}：不画假采纳`, c)
    }

    for (const status of ['starting', 'running']) {
      const r = lib.subagentReviewGate(run({ status }))
      ok(!r.canReview && r.blocked === 'running', `运行中（${status}）：不可处置`, r)
    }

    const archived = lib.subagentReviewGate(run({ review: 'archived' }))
    ok(archived.canPatch && archived.canDiscard && archived.blocked === null, '已归档且补丁还在：可以合并或放弃', archived)
    const archivedEmpty = lib.subagentReviewGate(run({ review: 'archived', diff: undefined }))
    ok(!archivedEmpty.canReview && archivedEmpty.blocked === 'no-worktree', '已归档且没有补丁：不给假入口', archivedEmpty)

    for (const review of ['merged', 'discarded', 'none']) {
      const r = lib.subagentReviewGate(run({ review }))
      ok(!r.canReview && r.blocked === 'nothing-to-review', `${review}：没有待审阅改动`, r)
    }

    const noDiff = lib.subagentReviewGate(run({ diff: undefined }))
    ok(!noDiff.canPatch && noDiff.canDiscard && noDiff.blocked === 'no-patch', '无补丁：可放弃、不可采纳', noDiff)

    const empty = lib.subagentReviewGate(run({ diff: { files: 0, additions: 0, deletions: 0, paths: [], truncated: false, patchPath: PATCH } }))
    ok(!empty.canPatch && empty.canDiscard && empty.blocked === 'no-patch', '零文件：可放弃、不可采纳', empty)
  }

  group('归档补丁读取：先登记再读，失败抛出明确原因')
  {
    const calls = []
    const io = {
      describeFiles: async (paths) => { calls.push(['describeFiles', paths]); return [{ ok: true, path: '/real/sub-42.patch' }] },
      readFileText: async (p) => { calls.push(['readFileText', p]); return { ok: true, text: 'diff --git a/x b/x\n', truncated: false } }
    }
    const patch = await lib.loadSubagentPatch(PATCH, io)
    ok(patch.patch.includes('diff --git'), '读到真实补丁文本', patch)
    ok(patch.truncated === false, '未截断标记正确', patch.truncated)
    ok(calls[0][0] === 'describeFiles' && calls[0][1][0] === PATCH, '先登记这条补丁路径', calls[0])
    ok(calls[1][0] === 'readFileText' && calls[1][1] === '/real/sub-42.patch', '读取登记后的真实路径', calls[1])

    const truncated = await lib.loadSubagentPatch(PATCH, {
      describeFiles: async () => [{ ok: true, path: PATCH }],
      readFileText: async () => ({ ok: true, text: 'partial', truncated: true })
    })
    ok(truncated.truncated === true && truncated.patch === 'partial', '超过 2MB 上限时带截断标记', truncated)

    await assert.rejects(
      lib.loadSubagentPatch(PATCH, { describeFiles: async () => [{ ok: false, error: '文件过大' }], readFileText: async () => ({ ok: true, text: '' }) }),
      /文件过大/,
      '登记失败抛出宿主原因'
    )
    await assert.rejects(
      lib.loadSubagentPatch(PATCH, { describeFiles: async () => [{ ok: true, path: PATCH }], readFileText: async () => ({ ok: false, error: '读取失败' }) }),
      /读取失败/,
      '读取失败抛出宿主原因'
    )
    ok(reportCounts.pass > 0, '（登记 / 读取失败都有明确原因，不静默当空补丁）')
  }

  const render = (props) => rt.render(lib.SubagentReview, props)
  const resetHooks = () => { rt = makeHookRuntime(); globalThis.__V3_HOOKS = rt }
  const callbacks = () => ({ onMerge: async () => {}, onDiscard: async () => {} })

  group('SubagentReview：不可处置时不出现任何按钮')
  {
    resetHooks()
    ok(render({ run: run({ isolation: 'controlled-cwd' }), ...callbacks() }) === null, 'controlled-cwd：不渲染审阅控件')
    ok(render({ run: run({ isolation: 'shared-cwd' }), ...callbacks() }) === null, 'shared-cwd：不渲染审阅控件')
    ok(render({ run: run({ status: 'running' }), ...callbacks() }) === null, '运行中：不渲染审阅控件')
    ok(render({ run: run({ review: 'archived', diff: undefined }), ...callbacks() }) === null, '已归档且没有补丁：不渲染审阅控件')
    ok(render({ run: run({ review: 'archived' }), ...callbacks() }) !== null, '已归档且补丁还在：仍可审阅')
    ok(render({ run: run({ review: 'merged' }), ...callbacks() }) === null, '已采纳：不渲染审阅控件')
  }

  group('SubagentReview：pending/conflict 只展示结果与查看差异，不给用户采纳或放弃')
  {
    resetHooks()
    const tree = render({ run: run(), ...callbacks() })
    ok(byTestId(tree, 'v3-subagent-review').length === 1, '渲染审阅区', tree)
    ok(byTestId(tree, 'v3-subagent-review-view').length === 1, '有查看差异', tree)
    ok(byTestId(tree, 'v3-subagent-review-merge').length === 0 && byTestId(tree, 'v3-subagent-review-discard').length === 0, '没有采纳 / 放弃按钮，处置交给主会话', tree)
    ok(textOf(byTestId(tree, 'v3-subagent-review-state')[0]) === 'sa.reviewPending', 'pending 显示待审阅', textOf(byTestId(tree, 'v3-subagent-review-state')[0]))

    const conflictTree = render({ run: run({ review: 'conflict' }), ...callbacks() })
    ok(textOf(byTestId(conflictTree, 'v3-subagent-review-state')[0]) === 'sa.reviewConflict', 'conflict 显示冲突说明', textOf(byTestId(conflictTree, 'v3-subagent-review-state')[0]))

    const noPatch = render({ run: run({ diff: undefined }), ...callbacks() })
    ok(byTestId(noPatch, 'v3-subagent-review-view').length === 0, '无补丁不画查看', noPatch)
  }

  group('SubagentReview：查看差异走 run 自己的归档补丁')
  {
    resetHooks()
    const loads = []
    const props = {
      run: run(),
      onMerge: async () => {},
      onDiscard: async () => {},
      loadPatch: async (p) => { loads.push(p); return { patch: 'diff --git a/x b/x\n', truncated: false } }
    }
    const diffs = (tree) => collect(tree, (el) => typeof el.type === 'function' && el.type.name === 'DiffView')
    let tree = render(props)
    byTestId(tree, 'v3-subagent-review-view')[0].props.onPress()
    tree = render(props)
    ok(loads.length === 1 && loads[0] === PATCH, '按这条运行的 patchPath 读取，不取前台会话', loads)
    ok(byTestId(tree, 'v3-subagent-review-diff').length === 1, '打开 diff 容器', tree)
    await tick()
    tree = render(props)
    const diffEls = diffs(tree)
    ok(diffEls.length === 1 && diffEls[0].props.patch.includes('diff --git'), '补丁交给 v3 DiffView 渲染', diffEls.length)
  }

  group('SubagentReview：补丁读取失败就地提示，不装空 DiffView')
  {
    resetHooks()
    const diffs = (tree) => collect(tree, (el) => typeof el.type === 'function' && el.type.name === 'DiffView')
    const props = { run: run(), onMerge: async () => {}, onDiscard: async () => {}, loadPatch: async () => { throw new Error('登记被拒') } }
    let tree = render(props)
    byTestId(tree, 'v3-subagent-review-view')[0].props.onPress()
    tree = render(props)
    await tick()
    tree = render(props)
    ok(byTestId(tree, 'v3-subagent-review-diff-error').length === 1, '显示读取失败', tree)
    ok(diffs(tree).length === 0, '不装空 DiffView', tree)
    ok(collect(tree, (el) => flattenText(el).includes('登记被拒')).length >= 1, '带出宿主原因', tree)
  }

  group('SubagentReview：没有确认框与处置回调')
  {
    resetHooks()
    const tree = render({ run: run(), ...callbacks() })
    ok(byTestId(tree, 'v3-subagent-review-dialog').length === 0 && byTestId(tree, 'v3-subagent-review-confirm').length === 0, '不再弹确认框', tree)
  }

  process.stdout.write(`\n${reportCounts.fail === 0 ? '全部通过' : '有失败'}：${reportCounts.pass} 通过 / ${reportCounts.fail} 失败\n`)
  await rm(outdir, { recursive: true, force: true })
  if (reportCounts.fail || reportCounts.pass === 0) process.exit(1)
}

main().catch(async (error) => {
  process.stderr.write(`\n[测试异常] ${error && error.stack ? error.stack : error}\n`)
  process.exit(1)
})

#!/usr/bin/env node
import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, normalize } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { fillMissingExports } from './lib/stub-exports.mjs'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const posix = (p) => p.replace(/\\/g, '/')
const abs = (rel) => normalize(resolve(ROOT, rel))

let pass = 0
let fail = 0
function ok(cond, label, detail) {
  if (cond) {
    pass += 1
    process.stdout.write(`  ✓ ${label}\n`)
  } else {
    fail += 1
    process.stdout.write(`  ✗ ${label}  ← 实际: ${detail === undefined ? '' : JSON.stringify(detail)}\n`)
  }
}
function group(name) {
  process.stdout.write(`\n▌${name}\n`)
}

const REACT_SHIM = `const rt = () => globalThis.__V3_HOOKS
export const Fragment = Symbol.for('v3.fragment')
export function useState(init) { return rt().useState(init) }
export function useEffect(fn, deps) { return rt().useEffect(fn, deps) }
export function useLayoutEffect(fn, deps) { return rt().useEffect(fn, deps) }
export function useRef(init) { return rt().useRef(init) }
export function useMemo(fn) { return fn() }
export function useCallback(fn) { return fn }
export function useSyncExternalStore(_sub, getSnapshot) { return getSnapshot() }
export function useDebugValue() {}
export function createContext(value) { return { __value: value, Provider: () => null } }
export function useContext(context) { return context.__value }
export function useId() { return rt().useId() }
export function createElement(type, props, ...children) { const out = props ? { ...props } : {}; if (children.length) out.children = children.length === 1 ? children[0] : children; return { type, props: out } }
export function forwardRef(fn) { return fn }
export function memo(fn) { return fn }
export function isValidElement(el) { return !!el && typeof el === 'object' && 'type' in el && 'props' in el }
export default { Fragment, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useSyncExternalStore, useDebugValue, createContext, useContext, useId, createElement, forwardRef, memo, isValidElement }
`

const JSX_SHIM = `import { createElement, Fragment } from './react-shim.mjs'
export { Fragment }
export function jsx(type, props, key) { const el = createElement(type, props); if (key !== undefined) el.key = key; return el }
export const jsxs = jsx
export const jsxDEV = jsx
`

function installGlobals() {
  globalThis.__V3_STORE = {}
  globalThis.window = {
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {}
  }
  globalThis.requestAnimationFrame = (fn) => { try { fn(0) } catch { } return 0 }
  globalThis.cancelAnimationFrame = () => {}
}

function makeHookRuntime() {
  const rt = {
    cells: [], idx: 0, effects: [], dirty: false, seq: 0,
    slot(kind) {
      const i = rt.idx++
      let c = rt.cells[i]
      if (!c || c.kind !== kind) c = rt.cells[i] = { kind, has: false, value: undefined, deps: undefined }
      return c
    },
    useState(init) {
      const c = rt.slot('state')
      if (!c.has) { c.value = typeof init === 'function' ? init() : init; c.has = true }
      const set = (v) => {
        const next = typeof v === 'function' ? v(c.value) : v
        if (!Object.is(next, c.value)) { c.value = next; rt.dirty = true }
      }
      return [c.value, set]
    },
    useRef(init) {
      const c = rt.slot('ref')
      if (!c.has) { c.value = { current: init }; c.has = true }
      return c.value
    },
    useEffect(fn, deps) {
      const c = rt.slot('effect')
      const prev = c.deps
      const changed = !c.has || deps === undefined || deps.length !== prev.length || deps.some((d, i) => !Object.is(d, prev[i]))
      if (changed) { c.deps = deps ? [...deps] : undefined; c.has = true; rt.effects.push(fn) }
    },
    useId() { return `v3id-${rt.seq++}` },
    render(Component, props) {
      let tree
      let guard = 0
      do {
        rt.dirty = false
        rt.idx = 0
        rt.effects = []
        tree = Component(props || {})
        for (const fn of rt.effects) fn()
      } while (rt.dirty && ++guard < 100)
      if (guard >= 100) throw new Error('浅渲染未收敛')
      return tree
    }
  }
  return rt
}

function collect(node, pred, out = []) {
  if (Array.isArray(node)) { for (const n of node) collect(n, pred, out); return out }
  if (!node || typeof node !== 'object') return out
  if (pred(node)) out.push(node)
  if (node.props?.children !== undefined) collect(node.props.children, pred, out)
  return out
}
const byTestId = (tree, id) => collect(tree, (el) => el.props && el.props['data-testid'] === id)
const textOf = (el) => (typeof el.props?.children === 'string' ? el.props.children : '')
const flattenText = (node) => {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenText).join('')
  if (node && typeof node === 'object' && node.props) return flattenText(node.props.children)
  return ''
}

const DEFINE = {
  'import.meta.env.DEV': 'false',
  'import.meta.env.PROD': 'true',
  'process.env.NODE_ENV': '"production"',
  requestAnimationFrame: 'globalThis.requestAnimationFrame',
  cancelAnimationFrame: 'globalThis.cancelAnimationFrame'
}

const STORE_STUB = `export const useStore = (selector) => selector(globalThis.__V3_STORE)
useStore.getState = () => globalThis.__V3_STORE
useStore.setState = (patch) => { Object.assign(globalThis.__V3_STORE, typeof patch === 'function' ? patch(globalThis.__V3_STORE) : patch) }
`

const UI_STUB = `export function Button(props){ return null } Button.__stub='ui-button'
export function IconButton(props){ return null } IconButton.__stub='ui-iconbutton'
export function Badge(props){ return null } Badge.__stub='ui-badge'
export function Dialog(props){ return null } Dialog.__stub='ui-dialog'
export function Modal(props){ return null } Modal.__stub='ui-modal'
export function ModalOverlay(props){ return null } ModalOverlay.__stub='ui-modal-overlay'
export function ProgressBar(props){ return null } ProgressBar.__stub='ui-progress'
export function StatusDot(props){ return null } StatusDot.__stub='ui-status-dot'
export function StatusSlot(props){ return null } StatusSlot.__stub='ui-status-slot'
export function Card(props){ return null } Card.__stub='ui-card'
export function ShimmerText(props){ return null } ShimmerText.__stub='ui-shimmer'
`

const ICON_STUB = `export function Icon(){ return null } Icon.__stub='icon'
`

const DIFF_STUB = `export function DiffView(){ return null } DiffView.__stub='diff'
`

const I18N_STUB = `export function useT(){ return (k, vars) => vars ? k + JSON.stringify(vars) : String(k) }
export function useI18n(){ return { lang: 'zh-CN', t: (k) => String(k) } }
export function translate(_l,k){ return String(k) }
`

const TEXT_STUB = `export function useSessionText(){ return (k, vars) => { let s = String(k); if (vars) for (const [n,v] of Object.entries(vars)) s = s.split('{'+n+'}').join(String(v)); return s } }
export function sessionText(_l,k, vars){ let s = String(k); if (vars) for (const [n,v] of Object.entries(vars)) s = s.split('{'+n+'}').join(String(v)); return s }
`

function makeStubPlugin(rawMap) {
  const stubMap = new Map(Object.entries(rawMap).map(([rel, src]) => [abs(rel), src]))
  return {
    name: 'v3-turn-lines-stubs',
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (!args.importer || !args.resolveDir) return undefined
        const base = resolve(args.resolveDir, args.path)
        for (const e of ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js']) {
          const key = normalize(base + e)
          if (stubMap.has(key)) return { path: `v3stub:${key}`, namespace: 'v3stub' }
        }
        return undefined
      })
      b.onLoad({ filter: /.*/, namespace: 'v3stub' }, (args) => {
        const key = args.path.slice('v3stub:'.length)
        return { contents: fillMissingExports(key, stubMap.get(key) ?? 'export {}'), loader: 'js' }
      })
    }
  }
}

async function buildBundle(outdir) {
  const reactShim = join(outdir, 'react-shim.mjs')
  const jsxShim = join(outdir, 'jsx-shim.mjs')
  await writeFile(reactShim, REACT_SHIM)
  await writeFile(jsxShim, JSX_SHIM)
  const entry = join(outdir, 'entry.ts')
  await writeFile(entry, [
    `export * from '${posix(abs('src/renderer/src/features/session/turn-lines.ts'))}'`,
    `export { SubagentLine, subagentTitle } from '${posix(abs('src/renderer/src/features/session/SubagentLine.tsx'))}'`,
    `export { orderSubagentRuns, subagentListRank, subagentListSlice, subagentNeighbor, subagentRowFocusTarget, subagentSessionPeers, useSubagentGroups } from '${posix(abs('src/renderer/src/features/session/subagent-list.ts'))}'`,
    `export { switchSubagentPane } from '${posix(abs('src/renderer/src/features/session/subagent-actions.ts'))}'`,
    `export { toolExpansion } from '${posix(abs('src/renderer/src/features/session/tool-expansion.ts'))}'`,
    `export { ErrorCard } from '${posix(abs('src/renderer/src/features/session/ErrorCard.tsx'))}'`,
    `export { CompactionMarker, CompactCommandEcho } from '${posix(abs('src/renderer/src/features/session/CompactionMarker.tsx'))}'`,
    `export { BranchSummary } from '${posix(abs('src/renderer/src/features/session/BranchSummary.tsx'))}'`,
    `export { modelErrorNotice, TRUNCATED_OUTPUT_NOTICE } from '${posix(abs('src/shared/model-errors.ts'))}'`,
    `export { useStore } from '${posix(abs('src/renderer/src/state/store.ts'))}'`,
    `export { useRunsV3 } from '${posix(abs('src/renderer/src/state/runs-v3.ts'))}'`,
    `export { useUiV3 } from '${posix(abs('src/renderer/src/state/ui-v3.ts'))}'`,
    `export { useRightPanel } from '${posix(abs('src/renderer/src/state/right-panel.ts'))}'`
  ].join('\n'))
  const out = join(outdir, 'bundle.mjs')
  await build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    logLevel: 'silent',
    jsx: 'automatic',
    resolveExtensions: ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'],
    loader: { '.css': 'empty' },
    define: DEFINE,
    alias: { react: reactShim, 'react/jsx-runtime': jsxShim, 'react/jsx-dev-runtime': jsxShim },
    plugins: [makeStubPlugin({
      'src/renderer/src/state/store.ts': STORE_STUB,
      'src/renderer/src/ui/index.ts': UI_STUB,
      'src/renderer/src/features/session/Icon.tsx': ICON_STUB,
      'src/renderer/src/features/session/SubagentComposer.tsx': `export function SubagentComposer(){ return null } SubagentComposer.__stub='sa-composer'\n`,
      'src/renderer/src/i18n/index.tsx': I18N_STUB,
      'src/renderer/src/features/session/text.ts': TEXT_STUB,
      'src/renderer/src/features/diff/index.ts': DIFF_STUB
    })]
  })
  return out
}

const notice = (raw) => lib.modelErrorNotice(raw)

const subagentRun = (over = {}) => ({
  id: 'sub-1',
  task: '补齐 PKCE 单元测试',
  cwd: '/p',
  parentSessionId: 'sess-a',
  parentRunId: 'run-a',
  parentMessageId: 'a1',
  isolation: 'worktree',
  status: 'running',
  startedAt: 1_000,
  transcript: [],
  review: 'none',
  ...over
})

const runSnapshot = (over = {}) => ({
  runId: 'sub-1',
  code: 'S12·1',
  kind: 'subagent',
  sessionId: 'sess-a',
  parentRunId: 'run-a',
  title: '子 Agent',
  model: { provider: 'anthropic', id: 'sonnet', label: 'Sonnet 5.5', thinking: '中' },
  startedAt: 1_000,
  phase: { kind: 'running', since: 1_000, activity: 'tool', tool: { name: 'read', label: 'read', callId: 't1' } },
  counts: { tools: 3, edits: 1, errors: 0 },
  ...over
})

let lib
let rt

async function main() {
  installGlobals()
  const outdir = await mkdtemp(join(tmpdir(), 'yan-v3-turn-lines-'))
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

  group('错误归类 → 可用动作（看脱敏原文，不被解释文案带偏）')
  {
    const rate = lib.errorCardModel(notice('429 rate limit exceeded'))
    ok(rate && rate.kind === 'quota' && rate.quotaScope === 'rate', '限流认成 quota/rate', rate && [rate.kind, rate.quotaScope])
    ok(rate && rate.actions.includes('retry') && rate.actions.includes('model'), '限流给重试 + 换模型', rate && rate.actions)

    const usage = lib.errorCardModel(notice("You've used all 100 free requests for today"))
    ok(usage && usage.kind === 'quota' && usage.quotaScope === 'usage', '额度用尽认成 quota/usage', usage && [usage.kind, usage.quotaScope])
    ok(usage && !usage.actions.includes('retry') && usage.actions.includes('model'), '额度用尽不给重试，只给换模型', usage && usage.actions)

    const balance = lib.errorCardModel(notice('429 You exceeded your current quota, please check your plan and billing details.'))
    ok(balance && balance.kind === 'quota' && balance.quotaScope === 'usage', 'OpenAI insufficient_quota 不认成限流', balance && [balance.kind, balance.quotaScope])
    ok(balance && !balance.actions.includes('retry') && !balance.actions.includes('wait') && balance.actions.includes('model'), 'OpenAI insufficient_quota 只给换模型', balance && balance.actions)

    const auth = lib.errorCardModel(notice('401 unauthorized invalid api key'))
    ok(auth && auth.kind === 'auth' && auth.actions.length === 1 && auth.actions[0] === 'model', '认证失败只给换模型', auth && auth.actions)

    const context = lib.errorCardModel(notice('context length exceeded'))
    ok(context && context.kind === 'context' && context.actions.length === 1 && context.actions[0] === 'compact', '上下文超限给压缩', context && context.actions)

    const aborted = lib.errorCardModel(notice('Request aborted by user'))
    ok(aborted && aborted.kind === 'aborted' && aborted.actions.length === 0, '用户取消不给动作', aborted && aborted.actions)

    const generic = lib.errorCardModel(notice('fetch failed ECONNRESET'))
    ok(generic && generic.kind === 'retryable' && generic.actions.includes('retry') && generic.actions.includes('model'), '网络类给重试 + 换模型', generic && generic.actions)

    const cut = lib.errorCardModel(lib.TRUNCATED_OUTPUT_NOTICE)
    ok(cut && cut.kind === 'truncated' && cut.actions.length === 0, '输出被截断单独成类，不给重试或换模型', cut && [cut.kind, cut.actions])
    ok(cut && lib.errorTitleKey(cut) === 'errorTitleTruncated', '截断用自己的标题', cut && lib.errorTitleKey(cut))

    ok(lib.errorCardModel('') === null && lib.errorCardModel(undefined) === null, '没有错误文本就不出卡片')
    ok(lib.errorTitleKey(usage) === 'errorTitleQuotaUsage' && lib.errorTitleKey(rate) === 'errorTitleQuotaRate', '额度标题按细分走不同文案')
  }

  group('重试定位这一轮的用户提示')
  {
    const messages = [
      { id: 'u1', role: 'user', text: '第一问' },
      { id: 'a1', role: 'assistant', text: '答一' },
      { id: 'u2', role: 'user', text: '第二问', images: [{ mimeType: 'image/png', data: 'AAA' }] },
      { id: 'a2', role: 'assistant', text: '答二' }
    ]
    const p2 = lib.promptForTurn(['a2'], messages)
    ok(p2 && p2.text === '第二问' && p2.images.length === 1 && p2.images[0].mimeType === 'image/png', '取到这一轮前最近的用户提示与图片', p2)
    const p1 = lib.promptForTurn(['a1'], messages)
    ok(p1 && p1.text === '第一问', '更早的回合取到它自己的提示', p1)
    ok(lib.promptForTurn(['missing'], messages) === null, '定位不到就不给提示（也就不给重试）')
  }

  group('压缩标记：进行中优先，其次最近一次')
  {
    const running = { status: 'running', reason: 'threshold' }
    const last = { status: 'completed', reason: 'manual' }
    const a = lib.compactionLineModel(running, last)
    ok(a && a.running === true && a.run === running, '有进行中的压缩就先显示它', a && a.running)
    const b = lib.compactionLineModel(undefined, last)
    ok(b && b.running === false && b.run === last, '没有进行中就显示最近一次')
    ok(lib.compactionLineModel(undefined, undefined) === null, '没有记录就不显示（历史缺记录不写未发生过）')
    const msgs = [
      { id: 'u1', role: 'user', text: 'a', timestamp: 100 },
      { id: 'a1', role: 'assistant', text: 'b', timestamp: 110 },
      { id: 'u2', role: 'user', text: 'c', timestamp: 300 },
      { id: 'a2', role: 'assistant', text: 'd', timestamp: 310 }
    ]
    ok(lib.compactionAnchorId(msgs, { status: 'completed', startedAt: 200, endedAt: 250 }) === 'a1', '压缩标记锚定在压缩发生时的回合，不跟随后续新回合')
    ok(lib.compactionAnchorId(msgs, { status: 'completed', startedAt: 400 }) === 'a2', '刚压缩完时显示在最新回合')
    ok(lib.compactionAnchorId(msgs, { status: 'completed', startedAt: 50 }) === null, '早于所有回复的压缩不挂到任何回合')
    ok(lib.compactionAnchorId(msgs, undefined) === null, '没有压缩记录不显示')
  }

  group('分支摘要：按视图身份取分叉来源')
  {
    const sessions = [
      { id: 'sess-a', path: 'C:\\p\\A.jsonl', branchOrigin: '父会话里那句话' },
      { id: 'sess-b', path: 'C:/p/B.jsonl', branchOrigin: '' }
    ]
    ok(lib.branchOriginOf(sessions, { sessionId: 'sess-a', sessionFile: null }) === '父会话里那句话', '按 id 取到分叉来源')
    ok(lib.branchOriginOf(sessions, { sessionId: null, sessionFile: 'c:/p/a.jsonl' }) === '父会话里那句话', 'path-only 视图按归一化路径取到来源')
    ok(lib.branchOriginOf(sessions, { sessionId: 'sess-b', sessionFile: null }) === null, '根会话没有来源就不显示')
    ok(lib.branchOriginOf(sessions, { sessionId: null, sessionFile: 'C:/p/missing.jsonl' }) === null, '匹配不到就不猜')
  }

  group('视图边缘：会话级行只画一次')
  {
    const messages = [
      { id: 'u1', role: 'user', text: '问' },
      { id: 'a1', role: 'assistant', text: '答一' },
      { id: 'a2', role: 'assistant', text: '答二' }
    ]
    ok(lib.viewEdge(['a1'], messages, false).first === true, '第一条助手回合 = 首条')
    ok(lib.viewEdge(['a2'], messages, false).first === false, '后面的回合不是首条')
    ok(lib.viewEdge(['a2'], messages, false).last === true, '含最后一条消息的回合 = 末条')
    ok(lib.viewEdge(['a1'], messages, false).last === false, '不含量最后一条消息的回合不是末条')
    ok(lib.viewEdge(['a2'], messages, true).last === true, '流式中的回合算末条')
    ok(lib.viewEdge(['a1'], [], false).first === false, '消息为空时不冒认边缘')
  }

  group('子 Agent 行：运行投影优先，只有 agent_settled 才算终态')
  {
    const fromPhase = lib.subagentLineModel(subagentRun({ status: 'done', endedAt: 5_000 }), runSnapshot(), 9_000)
    ok(fromPhase.phase && fromPhase.phase.kind === 'running', '有快照时状态取自 runs-v3 阶段')
    ok(fromPhase.terminal === false && fromPhase.live === true, '快照仍在 running：即使子代理记录写了 done 也不算终态', { terminal: fromPhase.terminal, live: fromPhase.live })
    ok(fromPhase.code === 'S12·1', '编号取快照', fromPhase.code)
    ok(fromPhase.model === 'Sonnet 5.5 · 中', '模型取快照的 label 与思考档', fromPhase.model)
    ok(fromPhase.isolation === 'worktree', '范围来自子代理记录')

    const settled = lib.subagentLineModel(subagentRun({ status: 'running' }), runSnapshot({ phase: { kind: 'done', at: 4_000, seen: false } }), 9_000)
    ok(settled.terminal === true && settled.live === false, '快照 done：终态', { terminal: settled.terminal, live: settled.live })
    ok(settled.elapsedMs === 3_000, '终态用结束时刻算用时', settled.elapsedMs)

    const noSnapshot = lib.subagentLineModel(subagentRun({ status: 'error', endReason: 'timeout' }), undefined, 9_000)
    ok(noSnapshot.phase === null && noSnapshot.terminal === true, '没有快照退回子代理记录：非运行态即终态')
    ok(noSnapshot.outcomeKey === 'timeout', '超时说成 timeout，不压成失败', noSnapshot.outcomeKey)

    const running = lib.subagentLineModel(subagentRun({ startedAt: 1_000 }), undefined, 4_500)
    ok(running.terminal === false && running.elapsedMs === 3_500, '运行中用 now 算已用时长', running.elapsedMs)

    const diff = lib.subagentLineModel(subagentRun({ status: 'done', endedAt: 2_000, diff: { files: 3, additions: 10, deletions: 2, paths: [], truncated: false } }), undefined, 9_000)
    ok(diff.diff && diff.diff.files === 3 && diff.diff.additions === 10, '改动统计只在有文件时给出', diff.diff)
    const noDiff = lib.subagentLineModel(subagentRun({ status: 'done', endedAt: 2_000, diff: { files: 0, additions: 0, deletions: 0, paths: [], truncated: false } }), undefined, 9_000)
    ok(noDiff.diff === null, '没有改动就不写统计')

    ok(lib.findSubagentSnapshot([{ runId: 'sub-1', kind: 'session' }], 'sub-1') === undefined, '只认 kind=subagent 的快照')
    ok(lib.findSubagentSnapshot([runSnapshot()], 'sub-1')?.runId === 'sub-1', '按 runId 找到子代理快照')
  }

  const store = (over = {}) => {
    globalThis.__V3_STORE = {
      subagents: [],
      approvals: [],
      session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A' },
      peekedSessionId: null,
      peekedPath: null,
      messages: [],
      sessions: [],
      send: async () => true,
      cycleModel: async () => {},
      compact: async () => {},
      ...over
    }
    return globalThis.__V3_STORE
  }

  const panelOf = () => { const st = lib.useRightPanel.getState(); return st.byKey[st.key] ?? { open: false, active: null, surfaces: [], maximized: false } }
  const panelIds = () => panelOf().surfaces.map((item) => item.id)
  const setPanel = (ids, active, open = true) => lib.useRightPanel.setState({ key: 'home', order: ['home'], byKey: { home: { open, active, maximized: false, surfaces: ids.map((id) => id.startsWith('subagent:') ? { id, kind: 'subagent', runId: id.slice(9) } : { id, kind: id }) } } })
  const resetPanes = () => setPanel(['files'], 'files', false)

  const kind = (name) => (el) => typeof el.type === 'function' && (el.type.name === name || new RegExp('^' + name + '[0-9]+$').test(el.type.name))
  const stub = (name) => (el) => typeof el.type === 'function' && el.type.__stub === name
  const rowsOf = (line) => collect(line, kind('SubagentRow'))
  const tilesOf = (line) => collect(line, kind('SubagentTile'))
  const summaryOf = (sum) => {
    const status = collect(sum, kind('CardStatus'))[0]
    const meta = collect(sum, kind('CardMeta'))[0]
    return { tone: status?.props.tone, status: flattenText(status?.props.children), title: flattenText(collect(sum, kind('CardTitle'))[0]?.props.children), meta: meta ? flattenText(meta.props.children) : null }
  }
  const renderRowEl = (el) => {
    const saved = rt.cells
    rt.cells = []
    const out = rt.render(el.type, el.props)
    rt.cells = saved
    return out
  }
  const resetExpansion = () => lib.toolExpansion.clear()

  group('SubagentLine：单个子 Agent 是一行，点开右侧转录窗格')
  {
    lib.useRunsV3.setState({ runs: [runSnapshot()], revision: 1, syncing: false, error: null, buffer: [] })
    resetPanes()
    resetExpansion()
    rt.cells = []
    store({ subagents: [subagentRun({ status: 'done', endedAt: 5_000, toolCalls: 4, usage: { input: 9_000, output: 3_000 }, result: { summary: '补齐了 PKCE 测试', summaryTruncated: false, summaryFrom: 'last-message', sources: ['src/a.ts'], artifacts: ['test/a.test.ts'], openQuestions: [], at: 5_000 } })] })
    const turn = { kind: 'assistant', id: 'a1', sourceIds: ['a1'] }
    const line = rt.render(bundle.SubagentLine, { turn })
    ok(line && byTestId(line, 'v3-subagents').length === 1 && line.props['data-layout'] === 'single', '挂在这一轮上的子 Agent 渲染成单行', line?.props['data-layout'])
    ok(byTestId(line, 'v3-subagents-sum').length === 0 && byTestId(line, 'v3-subagents-progress').length === 0, '只有一条时不加组头与进度条')
    ok(collect(line, kind('Card')).length === 1 && byTestId(line, 'v3-subagent-list').length === 1, '行放在 ui/Card 里的列表中')
    ok(collect(line, kind('Card'))[0].props.receipt === true, '已结束的子 Agent 卡片用历史回执外观')
    const rowEl = rowsOf(line)[0]
    ok(!!rowEl, '行组件存在')
    const row = renderRowEl(rowEl)
    ok(row.type === 'button' && row.props.type === 'button' && row.props.className.includes('ui-row'), '整行是按钮，外观来自 ui-row（Tab 可达，Enter 打开）', row.props.className)
    ok(row.props['data-state'] === 'done', '行状态取自任务行（subagent-task-rows）', row.props['data-state'])
    const stateIcon = collect(row, kind('SubagentStateIcon'))[0]
    ok(stateIcon?.props.state === 'done', '状态用小图标表示', stateIcon?.props.state)
    const task = flattenText(byTestId(row, 'v3-subagent-task')[0])
    ok(task.includes('PKCE') && !task.startsWith('已完成'), '完成后标题只写任务，状态交给图标', task)
    ok(textOf(byTestId(row, 'v3-subagent-usage')[0]) === '4 个工具 · 12k token', '上下文未知时，完成后用量列是「N 个工具 · tokens」', textOf(byTestId(row, 'v3-subagent-usage')[0]))
    ok(textOf(byTestId(row, 'v3-subagent-time')[0]) === '4s', '用时单独一列', textOf(byTestId(row, 'v3-subagent-time')[0]))
    const bots = collect(row, kind('SubagentBot'))
    ok(bots.length === 1 && bots[0].props.size === 20, '行首 Bot 为 20px', bots.map((el) => el.props.size))
    ok(byTestId(row, 'v3-subagent-model').length === 0, '没有模型时不写模型名')
    ok(row.props['aria-current'] === undefined && row.props['data-selected'] === undefined, '未打开时不标选中')
    row.props.onClick()
    const ui = panelOf()
    ok(ui.open === true && ui.active === 'subagent:sub-1' && panelIds().includes('subagent:sub-1'), '点击后右栏打开 subagent:<runId> 标签并聚焦', ui)
    const pressed = renderRowEl(rowEl)
    ok(pressed.props['aria-current'] === 'true' && pressed.props['data-selected'] === '', '窗格打开时行显示为选中')
    pressed.props.onClick()
    ok(panelIds().filter((id) => id === 'subagent:sub-1').length === 1, '再点不会重复开标签')
    resetPanes()
  }

  group('SubagentLine：运行中显示最近动作与调用次数，模型名来自目录，失败显示原因')
  {
    lib.useRunsV3.setState({ runs: [], revision: 3, syncing: false, error: null, buffer: [] })
    resetPanes()
    resetExpansion()
    const turn = { kind: 'assistant', id: 'a1', sourceIds: ['a1'] }
    const renderRow = () => {
      rt.cells = []
      const line = rt.render(bundle.SubagentLine, { turn })
      return { line, row: renderRowEl(rowsOf(line)[0]) }
    }
    const flash = 'commandcode/deepseek/deepseek-v4.1-flash'
    store({
      subagents: [subagentRun({ model: flash, thinkingLevel: 'medium', latestActivity: '运行 read', toolCalls: 9, contextUsage: { tokens: 50_000, contextWindow: 200_000, percent: 25 } })],
      models: [{ provider: 'commandcode', id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }]
    })
    const { line, row } = renderRow()
    ok(byTestId(line, 'v3-subagents-live').length === 0, '不再单独写「N 个任务正在运行」')
    const name = byTestId(row, 'v3-subagent-model')[0]
    ok(flattenText(name) === 'DeepSeek V4.1 Flash · state.think.medium', '模型用菜单名，后接推理档位', name && flattenText(name))
    ok(collect(name, (el) => el?.props?.className === 'v3-sa-model-tail').length === 1, '推理档位单独一段，模型名过长时只截模型名')
    ok(name?.props.title === flash, '悬停保留完整模型身份', name?.props.title)
    const stateIcon = collect(row, kind('SubagentStateIcon'))[0]
    ok(stateIcon?.props.state === 'running', '运行中的状态图标', stateIcon?.props.state)
    ok(collect(byTestId(row, 'v3-subagent-task')[0], stub('ui-shimmer')).length === 1, '运行中的标题用 ShimmerText')
    ok(byTestId(row, 'v3-subagent-usage').length === 0, '运行中不写最近动作与调用次数')
    const gauge = collect(row, kind('ContextGauge'))[0]
    ok(gauge?.props.usage.percent === 25 && gauge?.props['data-testid'] === 'v3-subagent-context', '运行中显示上下文圆环', gauge?.props.usage)
    const liveTitle = textOf(byTestId(row, 'v3-subagent-task')[0])
    ok(!liveTitle.startsWith('进行中') && !liveTitle.startsWith('Running'), '运行中标题不带状态词', liveTitle)
    ok(byTestId(row, 'v3-subagent-time').length === 1, '运行中显示用时')
    ok(collect(line, kind('SubagentLive')).length === 0, '列表行只占一行，不在行下另起进度行')
    ok(String(row.props.title).includes('运行 read'), '运行中的最近动作放进行的悬停说明', row.props.title)
    store({ subagents: [subagentRun({ model: flash })], models: [] })
    const bare = renderRow().row
    ok(flattenText(byTestId(bare, 'v3-subagent-model')[0]) === 'deepseek/deepseek-v4.1-flash', '目录查不到时退回模型 id', flattenText(byTestId(bare, 'v3-subagent-model')[0] ?? {}))
    ok(byTestId(bare, 'v3-subagent-usage').length === 0 && collect(bare, kind('ContextGauge')).length === 0, '上下文未知时不画圆环与空的用量列')

    store({ subagents: [subagentRun({ model: flash, thinkingLevel: 'high' })], models: [], session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A', model: { provider: 'commandcode', id: 'deepseek/deepseek-v4.1-flash' }, thinkingLevel: 'high' } })
    const sameRow = renderRow().row
    ok(flattenText(byTestId(sameRow, 'v3-subagent-model')[0] ?? {}) === 'sa.thinkLevel{"level":"state.think.high"}', '与会话同模型时不写模型名，但仍显示「思考 档位」', flattenText(byTestId(sameRow, 'v3-subagent-model')[0] ?? {}))
    rt.cells = []
    store({ subagents: Array.from({ length: 5 }, (_, i) => subagentRun({ id: 'think-' + i, startedAt: 1000 + i, model: flash, thinkingLevel: 'low', latestActivity: '运行 bash' })), models: [] })
    const thinkTile = renderRowEl(tilesOf(rt.render(bundle.SubagentLine, { turn }))[0])
    ok(flattenText(byTestId(thinkTile, 'v3-subagent-think')[0] ?? {}) === '· state.think.low', '块的第三行在模型名后显示思考档位', flattenText(byTestId(thinkTile, 'v3-subagent-think')[0] ?? {}))
    ok(collect(thinkTile, (el) => el.props?.className === 'v3-sa-tile-detail').length === 1 && collect(thinkTile, (el) => el.props?.className === 'v3-sa-tile-foot').length === 1, '块固定三行：标题、详情、模型与档位')
    rt.cells = []


    store({ subagents: [subagentRun({ status: 'done', endedAt: 5_000, toolCalls: 4, usage: { input: 9_000, output: 3_000 }, contextUsage: { tokens: 20_000, contextWindow: 200_000, percent: 10 } })], models: [] })
    const finished = renderRow().row
    const doneGauge = collect(finished, kind('ContextGauge'))[0]
    ok(doneGauge?.props.usage.percent === 10 && byTestId(finished, 'v3-subagent-usage').length === 0, '完成后与运行中同样显示上下文圆环', doneGauge?.props.usage)
    ok(String(finished.props.title).includes('4 个工具 · 12k token'), '完成后的工具数与 tokens 放进行的悬停说明', finished.props.title)

    store({ subagents: [subagentRun({ status: 'error', endedAt: 4_000, error: '模型请求超时\n详细堆栈', toolCalls: 2 })], models: [] })
    const failed = renderRow().row
    const usage = byTestId(failed, 'v3-subagent-usage')[0]
    ok(failed.props['data-state'] === 'failed' && textOf(usage) === '模型请求超时', '失败行用量列是原因摘要（第一行）', textOf(usage))
    ok(usage.props.title === '模型请求超时\n详细堆栈', '悬停看完整原因', usage.props.title)
  }

  group('SubagentLine：多个子 Agent 是对齐的分组列表')
  {
    resetPanes()
    resetExpansion()
    const turn = { kind: 'assistant', id: 'a1', sourceIds: ['a1'] }
    const statuses = ['done', 'running', 'error', 'starting', 'done', 'running', 'cancelled']
    const many = statuses.map((status, i) => subagentRun({ id: 'sub-' + i, startedAt: 1000 + i, status, endedAt: status === 'running' || status === 'starting' ? undefined : 5000 + i, toolCalls: i }))
    lib.useRunsV3.setState({ runs: [runSnapshot({ runId: 'sub-5', phase: { kind: 'needs-you', since: 2_000, request: { id: 'r', type: 'danger', summary: 'x' } } })], revision: 4, syncing: false, error: null, buffer: [] })
    const phases = { 'sub-5': 'needs-you' }
    ok(bundle.orderSubagentRuns(many, phases).map((run) => run.id).join() === 'sub-2,sub-1,sub-3,sub-5,sub-0,sub-4,sub-6', '排序：失败 → 运行中 → 等待（启动中、需处理）→ 已结束，同组按创建顺序', bundle.orderSubagentRuns(many, phases).map((run) => run.id).join())
    ok(bundle.orderSubagentRuns(many).map((run) => run.id).join() === 'sub-2,sub-1,sub-5,sub-3,sub-0,sub-4,sub-6', '没有快照时运行中的按创建顺序排在等待之前')
    ok(bundle.subagentListRank({ status: 'error', dismissedAt: 9 }) === 3, '已忽略的失败不置顶')

    rt.cells = []
    store({ subagents: many, models: [] })
    const line = rt.render(bundle.SubagentLine, { turn })
    ok(line.props['data-layout'] === 'list', '有运行中的项时默认展开', line.props['data-layout'])
    ok(byTestId(line, 'v3-subagent-list')[0]?.props['data-layout'] === 'grid' && rowsOf(line).length === 0, '多于 4 个子 Agent 时铺成网格，不再是一行一个')
    ok(tilesOf(line).map((el) => el.props.run.id).join() === 'sub-2,sub-1,sub-3,sub-5,sub-0,sub-4,sub-6', '网格顺序与列表相同，12 个以内全部显示', tilesOf(line).map((el) => el.props.run.id).join())
    ok(byTestId(line, 'v3-subagents-more').length === 0, '没超过 12 个时不出「再显示」按钮')
    ok(bundle.subagentListSlice(bundle.orderSubagentRuns(many), false, null).hidden === 2, '列表的「再显示」仍按 5 行折叠')
    const sum = byTestId(line, 'v3-subagents-sum')[0]
    const live = summaryOf(sum)
    ok(live.status === 'subagentFailedCount' && live.tone === 'fail', '组头状态在前：有失败时失败优先、红色', JSON.stringify(live))
    ok(live.title === 'subagentCount · subagentLiveCount · subagentDoneCount · subagentStoppedCount', '标题写总数与其余状态计数', live.title)
    ok(live.meta === null, '运行中不写用量元信息', live.meta)
    rt.cells = []
    store({ subagents: many, models: [], approvals: [{ id: 'ap-1', subagentId: 'sub-1' }, { id: 'ap-3', subagentId: 'sub-3' }, { id: 'ap-5', subagentId: 'sub-5' }] })
    const waitingLine = rt.render(bundle.SubagentLine, { turn })
    const waiting = summaryOf(byTestId(waitingLine, 'v3-subagents-sum')[0])
    ok(waiting.status === 'subagentAwaitingCount' && waiting.tone === 'ask', '有子 Agent 等审批时组头写「等你确认 n」、琥珀色', JSON.stringify(waiting))
    ok(waiting.title === 'subagentCount · subagentFailedCount · subagentDoneCount · subagentStoppedCount', '等审批的不再计入「进行中」', waiting.title)
    const waitingTile = renderRowEl(tilesOf(waitingLine).find((el) => el.props.run.id === 'sub-1'))
    const waitingDetail = collect(waitingTile, (el) => el.props?.className === 'v3-sa-tile-detail')[0]
    ok(flattenText(waitingDetail?.props.children) === 'awaitApproval' && waitingDetail?.props['data-warning'] === '', '等审批的块写「等你确认」，不再显示最近动作', flattenText(waitingDetail?.props.children))
    ok(collect(waitingTile, kind('SubagentStateIcon'))[0]?.props.awaiting === true, '等审批的块状态点切成等待')
    const endedRuns = [
      subagentRun({ id: 'sub-e0', startedAt: 1000, status: 'done', endedAt: 5000 }),
      subagentRun({ id: 'sub-e1', startedAt: 1001, status: 'cancelled', endReason: 'interrupted', endedAt: 5001 }),
      subagentRun({ id: 'sub-e2', startedAt: 1002, status: 'cancelled', endReason: 'stopped', endedAt: 5002 })
    ]
    rt.cells = []
    store({ subagents: endedRuns, models: [], approvals: [] })
    const endedSum = summaryOf(byTestId(rt.render(bundle.SubagentLine, { turn }), 'v3-subagents-sum')[0])
    ok(endedSum.status === 'subagentInterruptedCount' && endedSum.title === 'subagentCount · subagentDoneCount · subagentStoppedCount', '组头把「已中断」与「已停止」分开计数', JSON.stringify(endedSum))
    rt.cells = []
    store({ subagents: [endedRuns[1], { ...endedRuns[1], id: 'sub-e3' }], models: [], approvals: [] })
    const allInterrupted = summaryOf(byTestId(rt.render(bundle.SubagentLine, { turn }), 'v3-subagents-sum')[0])
    ok(allInterrupted.status === 'subagentAllInterrupted', '全部被退出中断时写「全部中断」，不写「全部停止」', JSON.stringify(allInterrupted))
    rt.cells = []
    store({ subagents: many, models: [] })
    ok(kind('CardSummary')(sum) && sum.props.expanded === true && sum.props['data-failed'] === '1', '组头是卡片摘要行（展开箭头），有失败时带失败标记')
    ok(!collect(line, kind('Card'))[0].props.receipt, '运行中的列表是普通卡片，不是历史回执')
    ok(byTestId(line, 'v3-subagents-progress').length === 1, '有运行中的项时显示进度条')
    ok(['v3-subagent-deck', 'v3-subagent-slot', 'v3-subagent-strip', 'v3-subagent-dots', 'v3-subagent-pos', 'v3-subagent-nav'].every((id) => byTestId(line, id).length === 0), '没有卡组、翻张、点点分页与滚轮提示')
    const list = byTestId(line, 'v3-subagent-list')[0]
    ok(list.props.role === 'group' && typeof list.props.onKeyDown === 'function' && list.props.tabIndex === undefined, '列表不是焦点停靠点，只处理行间方向键')
    ok(lib.useSubagentGroups.getState().byRun['sub-2']?.join() === 'sub-2,sub-1,sub-3,sub-5,sub-0,sub-4,sub-6', '列表顺序发布给转录窗格做上一个 / 下一个', lib.useSubagentGroups.getState().byRun['sub-2'])

    const swarm = Array.from({ length: 14 }, (_, i) => subagentRun({ id: 'swarm-' + i, startedAt: 1000 + i, status: 'running', toolCalls: i }))
    rt.cells = []
    resetExpansion()
    store({ subagents: swarm, models: [] })
    const crowded = rt.render(bundle.SubagentLine, { turn })
    const more = byTestId(crowded, 'v3-subagents-more')[0]
    ok(tilesOf(crowded).length === 12 && textOf(more) === 'subagentShowMore' && more.type.__stub === 'ui-button', '超过 12 个时先显示 12 块，其余折叠为「再显示 N 个」')
    more.props.onPress()
    const all = rt.render(bundle.SubagentLine, { turn })
    ok(tilesOf(all).length === 14 && textOf(byTestId(all, 'v3-subagents-more')[0]) === 'subagentShowLess', '展开后显示全部，按钮变「收起」')
    rt.cells = []
    ok(tilesOf(rt.render(bundle.SubagentLine, { turn })).length === 14, '展开状态存在展开存储里，重新挂载后保持')
    byTestId(rt.render(bundle.SubagentLine, { turn }), 'v3-subagents-more')[0].props.onPress()
    ok(tilesOf(rt.render(bundle.SubagentLine, { turn })).length === 12, '收起后回到前 12 块')

    setPanel(['subagent:swarm-13'], 'subagent:swarm-13')
    ok(tilesOf(rt.render(bundle.SubagentLine, { turn })).length === 14, '选中的块被折叠时整组展开，选中项不藏起来')
    resetPanes()
    resetExpansion()
    rt.cells = []
    store({ subagents: many, models: [] })

    byTestId(rt.render(bundle.SubagentLine, { turn }), 'v3-subagents-sum')[0].props.onPress()
    const folded = rt.render(bundle.SubagentLine, { turn })
    ok(folded.props['data-layout'] === 'summary' && byTestId(folded, 'v3-subagent-list').length === 0, '运行中也能手动收成一行')
    byTestId(folded, 'v3-subagents-sum')[0].props.onPress()

    const ended = many.map((run, i) => ({ ...run, status: i === 2 ? 'error' : 'done', endedAt: 5000 + i, usage: { input: 1000 } }))
    lib.useRunsV3.setState({ runs: [], revision: 5, syncing: false, error: null, buffer: [] })
    resetExpansion()
    rt.cells = []
    store({ subagents: ended, models: [] })
    const summary = rt.render(bundle.SubagentLine, { turn })
    const ended1 = summaryOf(byTestId(summary, 'v3-subagents-sum')[0])
    ok(summary.props['data-layout'] === 'summary' && rowsOf(summary).length === 0, '全部结束后自动收成一行摘要')
    ok(ended1.status === 'subagentFailedCount' && ended1.title === 'subagentCount · subagentDoneCount', '摘要状态写失败数，标题写总数与完成数', JSON.stringify(ended1))
    ok(ended1.meta === null, '组头只写状态与计数，窄屏不和用量争宽度', ended1.meta)
    ok(byTestId(summary, 'v3-subagents-sum')[0].props.title === '21 个工具 · 7.0k token · 4s', '收起时悬停组头可看用量', byTestId(summary, 'v3-subagents-sum')[0].props.title)
    ok(byTestId(summary, 'v3-subagents-usage').length === 0, '收起时不渲染列表里的用量行')
    ok(collect(summary, kind('Card'))[0].props.receipt === true, '全部结束后整组转为历史回执外观')
    ok(byTestId(summary, 'v3-subagents-progress').length === 0, '结束后不显示进度条')
    byTestId(summary, 'v3-subagents-sum')[0].props.onPress()
    rt.cells = []
    const reopened = rt.render(bundle.SubagentLine, { turn })
    ok(reopened.props['data-layout'] === 'list' && tilesOf(reopened).length === 7, '点击摘要展开，用户展开过的状态保持（7 个铺成网格）', reopened.props['data-layout'])
    ok(textOf(byTestId(reopened, 'v3-subagents-usage')[0]) === '21 个工具 · 7.0k token · 4s', '展开后在列表末尾写工具、tokens、整组用时', textOf(byTestId(reopened, 'v3-subagents-usage')[0]))
    ok(byTestId(reopened, 'v3-subagents-sum')[0].props.title === undefined, '展开后组头不再重复用量提示')

    resetExpansion()
    rt.cells = []
    store({ subagents: ended.map((run) => ({ ...run, status: 'done' })), models: [] })
    const clean = summaryOf(byTestId(rt.render(bundle.SubagentLine, { turn }), 'v3-subagents-sum')[0])
    ok(clean.status === 'subagentAllDone' && clean.tone === 'ok' && clean.title === 'subagentCount', '没有失败时状态写「全部完成」', JSON.stringify(clean))
    ok(byTestId(rt.render(bundle.SubagentLine, { turn }), 'v3-subagents-sum')[0].props['data-failed'] === undefined, '没有失败时不带失败标记')

    resetExpansion()
    rt.cells = []
    store({ subagents: [ended[0]], models: [] })
    ok(rt.render(bundle.SubagentLine, { turn }).props['data-layout'] === 'single', '单个已结束的子 Agent 仍是一行，不收成摘要')
  }

  group('子 Agent 列表：键盘、标题与转录窗格切换')
  {
    ok(bundle.subagentTitle('用联网搜索找「体育」领域最近 3 天的新闻：先运行 yan search query') === '用联网搜索找「体育」领域最近 3 天的新闻', '中文冒号前作短标题')
    const pathTask = 'Fix C:\\repo\\a.ts now'
    ok(bundle.subagentTitle(pathTask) === pathTask, '路径里的冒号不截断', bundle.subagentTitle(pathTask))
    ok(bundle.subagentTitle('修：x') === '修：x', '冒号前太短时保留整句')
    ok(bundle.subagentRowFocusTarget('ArrowDown', 0, 3) === 1 && bundle.subagentRowFocusTarget('ArrowUp', 2, 3) === 1 && bundle.subagentRowFocusTarget('Home', 2, 3) === 0 && bundle.subagentRowFocusTarget('End', 0, 3) === 2, '↑↓ / Home / End 在行间移动焦点')
    ok(bundle.subagentRowFocusTarget('ArrowUp', 0, 3) === null && bundle.subagentRowFocusTarget('ArrowDown', 2, 3) === null && bundle.subagentRowFocusTarget('Enter', 1, 3) === null && bundle.subagentRowFocusTarget('Tab', 1, 3) === null, '边界与 Enter / Tab 不拦截')
    ok(bundle.subagentNeighbor(['a', 'b', 'c'], 'b', -1) === 'a' && bundle.subagentNeighbor(['a', 'b', 'c'], 'b', 1) === 'c' && bundle.subagentNeighbor(['a', 'b'], 'a', -1) === null && bundle.subagentNeighbor(['a'], 'x', 1) === null, '上一个 / 下一个按列表顺序，到头为空')
    const sessionRuns = [
      subagentRun({ id: 'one', status: 'running', parentSessionId: 'chat', parentMessageId: 'm1', startedAt: 1 }),
      subagentRun({ id: 'two', status: 'running', parentSessionId: 'chat', parentMessageId: 'm2', startedAt: 2 }),
      subagentRun({ id: 'starting', status: 'starting', parentSessionId: 'chat', parentMessageId: 'm3', startedAt: 3 }),
      subagentRun({ id: 'finished', status: 'done', parentSessionId: 'chat', parentRunId: 'run-old', startedAt: 0 }),
      subagentRun({ id: 'foreign', status: 'running', parentSessionId: 'other' })
    ]
    ok(bundle.subagentSessionPeers(sessionRuns, sessionRuns[0]).map((run) => run.id).join() === 'one,two,starting', '转录窗格跨消息切换本会话全部运行与启动中的子代理')
    ok(bundle.subagentSessionPeers(sessionRuns, sessionRuns[3]).map((run) => run.id).includes('finished'), '正在查看的代理结束后仍保留当前位置')
    ok(bundle.subagentSessionPeers([subagentRun({id:'unknown',parentSessionId:undefined}),...sessionRuns], subagentRun({id:'unknown',parentSessionId:undefined})).length === 1, '归属不明时不串到其他会话')
    const batch = ['b1', 'b2', 'b3'].map((id, at) => subagentRun({ id, status: 'done', parentSessionId: 'chat', parentRunId: 'run-b', startedAt: at }))
    ok(bundle.subagentSessionPeers([...batch, ...sessionRuns], batch[0]).map((run) => run.id).join() === 'one,two,starting,b1,b2,b3', '同一轮派出的子代理都结束后仍可上下切换', bundle.subagentSessionPeers([...batch, ...sessionRuns], batch[0]).map((run) => run.id).join())

    setPanel(['files', 'subagent:s1', 'context'], 'subagent:s1')
    bundle.switchSubagentPane('s1', 's2')
    ok(panelIds().join() === 'files,subagent:s2,context' && panelOf().active === 'subagent:s2', '标签在原位换成另一个子 Agent，不新增标签', panelOf())
    setPanel(['subagent:s2', 'subagent:s3'], 'subagent:s2')
    bundle.switchSubagentPane('s2', 's3')
    ok(panelIds().join() === 'subagent:s2,subagent:s3' && panelOf().active === 'subagent:s3', '目标已打开时只切换焦点')
    resetPanes()
  }

  group('SubagentLine：未激活视图（peek 别的会话）不显示别的会话的子 Agent')
  {
    lib.useRunsV3.setState({ runs: [], revision: 2, syncing: false, error: null, buffer: [] })
    store({
      subagents: [subagentRun({ parentSessionId: 'sess-a' })],
      session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A' },
      peekedSessionId: 'sess-b',
      peekedPath: 'B'
    })
    const line = rt.render(bundle.SubagentLine, { turn: { kind: 'assistant', id: 'a1', sourceIds: ['a1'] } })
    ok(line === null || byTestId(line, 'v3-subagents').length === 0, '看 B 时不显示挂在 A 上的子 Agent')
  }

  group('ErrorCard：动作只在当前视图可用时出现')
  {
    store({ messages: [{ id: 'u1', role: 'user', text: '跑一下' }, { id: 'a2', role: 'assistant', text: 'x' }] })
    const active = rt.render(bundle.ErrorCard, { sourceIds: ['a2'], error: notice('429 rate limit exceeded') })
    ok(textOf(byTestId(active, 'v3-error-title')[0]) === 'errorTitleQuotaRate', '额度限流有类别标题', textOf(byTestId(active, 'v3-error-title')[0]))
    ok(byTestId(active, 'v3-error-retry').length === 1, '能定位提示时给重试')
    ok(byTestId(active, 'v3-error-model').length === 1, '限流也给换模型')
    ok(byTestId(active, 'v3-error-explanation').length === 1, '阻塞错误直接显示说明')
    ok(byTestId(active, 'v3-error-raw').length === 0, '原文默认收起')
    const lead = collect(active, kind('CardActions'))[0]?.props.lead
    ok(byTestId(lead, 'v3-error-copy').length === 1, '阻塞错误底部可复制详情')
    const rawToggle = byTestId(lead, 'v3-error-raw-toggle')[0]
    ok(!rawToggle || rawToggle.props['aria-expanded'] === false, '原文按钮默认未展开')
    rawToggle?.props.onPress()
    const opened = rt.render(bundle.ErrorCard, { sourceIds: ['a2'], error: notice('429 rate limit exceeded') })
    ok(!rawToggle || byTestId(opened, 'v3-error-raw').length === 1, '点「原文」后显示原始错误')
    const actionIds = collect(opened, (el) => /^v3-error-(retry|model|compact|wait)$/.test(el.props?.['data-testid'] ?? '')).map((el) => el.props['data-testid'])
    ok(actionIds[actionIds.length - 1] === 'v3-error-retry' && actionIds.length > 1, '主操作（重试）排在动作行最右', actionIds.join())
    const errorStatus = collect(opened, kind('CardStatus'))[0]
    ok(collect(opened, kind('Card'))[0]?.props.tone === 'fail' && errorStatus?.props.tone === 'fail' && flattenText(errorStatus.props.children) === 'errStatus', '阻塞错误用失败色描边与「出错」状态，不再整块红底')

    const auth = rt.render(bundle.ErrorCard, { sourceIds: ['a2'], error: notice('401 unauthorized') })
    ok(byTestId(auth, 'v3-error-retry').length === 0 && byTestId(auth, 'v3-error-model').length === 1, '认证失败不给重试，只给换模型')

    const aborted = rt.render(bundle.ErrorCard, { sourceIds: ['a2'], error: notice('Request aborted by user') })
    ok(byTestId(aborted, 'v3-error-retry').length === 0 && byTestId(aborted, 'v3-error-model').length === 0 && byTestId(aborted, 'v3-error-compact').length === 0, '取消不给任何动作按钮')

    rt.cells = []
    const recovered = rt.render(bundle.ErrorCard, { sourceIds: ['a2'], error: notice('503 service unavailable'), recovered: true })
    const recoveredToggle = byTestId(recovered, 'v3-error-toggle')[0]
    ok(collect(recovered, kind('Card'))[0]?.props.receipt === true && recovered.props?.receipt === true, '已恢复的错误退为历史回执', JSON.stringify(recovered.props?.receipt))
    ok(kind('CardSummary')(recoveredToggle) && recoveredToggle.props.expanded === false, '已恢复的错误整行可展开详情（折叠箭头，不是关闭）')
    ok(flattenText(collect(recovered, kind('CardStatus'))[0]?.props.children) === 'errRecoveredStatus', '状态写「已恢复」')
    ok(byTestId(recovered, 'v3-error-retry').length === 0 && byTestId(recovered, 'v3-error-model').length === 0, '已恢复的错误不给动作')
    rt.cells = []

    store({
      messages: [{ id: 'u1', role: 'user', text: '跑一下' }, { id: 'a2', role: 'assistant', text: 'x' }],
      session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A' },
      peekedSessionId: 'sess-b',
      peekedPath: 'B'
    })
    const inactive = rt.render(bundle.ErrorCard, { sourceIds: ['a2'], error: notice('429 rate limit exceeded') })
    ok(byTestId(inactive, 'v3-error-retry').length === 0 && byTestId(inactive, 'v3-error-model').length === 0, '未激活视图不提供任何动作（不操作别的会话）')
    ok(textOf(byTestId(inactive, 'v3-error-title')[0]) === 'errorTitleQuotaRate', '未激活视图仍如实显示原因')
    rt.cells = []
    store({ messages: [{ id: 'u1', role: 'user', text: '跑一下' }, { id: 'a2', role: 'assistant', text: 'x' }, { id: 'u2', role: 'user', text: '再来' }, { id: 'a3', role: 'assistant', text: 'y' }] })
    const past = rt.render(bundle.ErrorCard, { sourceIds: ['a2'], error: notice('503 service unavailable') })
    ok(byTestId(past, 'v3-error-card').length === 1 && byTestId(past, 'v3-error-retry').length === 0 && byTestId(past, 'v3-error-model').length === 0, '历史回合的错误卡只留原文与复制，不给重试')
    rt.cells = []
    store({ messages: [{ id: 'u1', role: 'user', text: '跑一下' }, { id: 'a2', role: 'assistant', text: 'x' }], session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A', isAgentRunning: true, retry: { attempt: 1, maxAttempts: 3, delayMs: 2000, at: 0 } } })
    ok(rt.render(bundle.ErrorCard, { sourceIds: ['a2'], error: notice('503 service unavailable') }) === null, '自动重试进行中不画错误卡，只留重试倒计时一处')
    rt.cells = []
    store({ messages: [{ id: 'u1', role: 'user', text: '跑一下' }, { id: 'a2', role: 'assistant', text: 'x' }] })
  }

  group('压缩标记 / 分支摘要：复用现有投影，只读显示')
  {
    store({
      session: {
        sessionId: 'sess-a',
        conversationId: 'sess-a',
        sessionFile: 'A',
        lastCompaction: { status: 'completed', reason: 'threshold', beforeTokens: 150_000, afterTokens: 32_000, afterMeasured: true }
      }
    })
    const marker = rt.render(bundle.CompactionMarker, {})
    ok(marker && byTestId(marker, 'v3-compaction-marker').length === 1, '有压缩记录就画标记行')
    const markerText = flattenText(marker)
    ok(markerText.includes('150k → 32k'), '两端 token 都拿到时写定量结果', markerText)
    ok(byTestId(marker, 'v3-compaction-elapsed').length === 0, '旧压缩缺少起止时间时不画耗时')
    store({ session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A', lastCompaction: { status: 'completed', reason: 'threshold', beforeTokens: 150_000, afterTokens: 32_000, startedAt: 1_000, endedAt: 13_000 } } })
    const timedText = flattenText(rt.render(bundle.CompactionMarker, {}))
    ok(timedText.includes('150k → ≈32k'), '压缩后读数未实测时标为估计值')
    ok(timedText.includes('150k → ≈32k') && timedText.endsWith('ctx.compactedElapsed{"seconds":"12"}'), '压缩耗时出现在 token 变化之后', timedText)
    ok(markerText.includes('compactionTitle'), '已完成压缩带「上下文已压缩」标题', markerText)
    store({ session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A', lastCompaction: { status: 'failed', reason: 'threshold', error: '摘要模型返回空结果' } } })
    const failedText = flattenText(rt.render(bundle.CompactionMarker, {}))
    ok(failedText.includes('compactionFailedTitle') && !failedText.includes('compactionTitle'), '压缩失败写「上下文压缩失败」而非「已压缩」', failedText)

    store({ session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A', compaction: { status: 'running', reason: 'overflow' } } })
    const running = rt.render(bundle.CompactionMarker, {})
    ok(running.props['data-running'] === '1', '进行中的压缩优先显示')
    ok(rt.render(bundle.CompactCommandEcho, {}) === null, '自动压缩不显示命令气泡')
    store({ compactCommand: { sessionId: 'sess-a', text: '/compact 只留代码' }, session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A', compaction: { status: 'running', reason: 'manual' } } })
    ok(flattenText(rt.render(bundle.CompactCommandEcho, {})).includes('/compact 只留代码'), '手动压缩把发出的命令显示为用户气泡')
    store({ compactCommand: null, session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A', lastCompaction: { status: 'completed', reason: 'manual' } } })
    ok(flattenText(rt.render(bundle.CompactCommandEcho, {})).includes('/compact'), '重载后手动压缩仍显示 /compact')
    ok(!flattenText(running).includes('compactionTitle'), '进行中不写「已压缩」', flattenText(running))

    store({ session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A' } })
    ok(rt.render(bundle.CompactionMarker, {}) === null, '没有记录就不显示（不写未发生过）')

    store({
      session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A' },
      sessions: [{ id: 'sess-a', path: 'A', branchOrigin: '父会话里那句话' }]
    })
    const branch = rt.render(bundle.BranchSummary, {})
    const span = collect(branch, (el) => el.props && el.props.title === '父会话里那句话')[0]
    ok(branch && byTestId(branch, 'v3-branch-summary').length === 1 && !!span, '分叉来源按当前视图匹配后只读显示')
    ok(flattenText(span) === 'branchFrom' && span.props.title === '父会话里那句话', '分支摘要行用 branchFrom 文案并把来源放在 title', { text: flattenText(span), title: span.props.title })

    store({ session: { sessionId: 'sess-a', conversationId: 'sess-a', sessionFile: 'A' }, sessions: [] })
    ok(rt.render(bundle.BranchSummary, {}) === null, '根会话没有来源就不显示')
  }

  process.stdout.write(`\n${fail === 0 ? '全部通过' : '有失败项'}：${pass} 通过 / ${fail} 失败\n`)
  await rm(outdir, { recursive: true, force: true })
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((err) => {
  process.stderr.write(`\n[未捕获] ${err && err.stack ? err.stack : err}\n`)
  process.exit(1)
})

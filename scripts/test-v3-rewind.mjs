#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { deferredSignal as defer } from './lib/test-deferred.mjs'
import { createTestReport, testGroup as group } from './lib/test-report.mjs'
import { bundleRendererTestEntry, rendererStubPlugin, writeRendererShims, RENDERER_TEST_DEFINES } from './lib/renderer-test-bundle.mjs'
import { REACT_SHIM_CORE, makeHookRuntime, collect, installSsrGlobalsWithTimers as installGlobals } from './lib/v3-test-renderer.mjs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, normalize } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const __EXTRA = {'Collapsible': 'export function Collapsible(p){ return p.children ?? null }', 'CollapsibleHeader': 'export function CollapsibleHeader(p){ return p.children ?? null }', 'CollapsiblePanel': 'export function CollapsiblePanel(p){ return p.children ?? null }', 'DiffStat': 'export function DiffStat(){ return null }', 'DialogFooter': 'export function DialogFooter(p){ return p.children ?? null }', 'FindBar': 'export function FindBar(){ return null }', 'ListRow': 'export function ListRow(p){ return p.children ?? null }', 'Spinner': 'export function Spinner(){ return null }', 'CollapsibleChevron': 'export function CollapsibleChevron(){ return null }', 'TermSpinner': 'export function TermSpinner(){ return null }', 'AsciiRule': 'export function AsciiRule(){ return null }'}
function __patch(key, src){ if (!/[\\/]ui[\\/]index\.ts$/.test(key)) return src; let out = src; for (const [n, code] of Object.entries(__EXTRA)) { if (!new RegExp('export (function|const|class) '+n+'\\b').test(out) && !new RegExp('export \\{[^}]*\\b'+n+'\\b').test(out)) out += '\n' + code } return out }

const posix = (p) => p.replace(/\\/g, '/')

const { report, ok } = createTestReport()

async function flush() {
  await new Promise((r) => setTimeout(r, 0))
  await new Promise((r) => setTimeout(r, 0))
}

function makeYan() {
  const calls = { preview: [], restore: [], undo: [] }
  const pending = { preview: null, restore: null, undo: null }
  const real = {
    checkpoints: {
      list: async () => [],
      preview: async (recordId) => {
        calls.preview.push(recordId)
        if (pending.preview) return await pending.preview.promise
        return { ok: true, changes: [], total: 0 }
      },
      restore: async (recordId) => {
        calls.restore.push(recordId)
        if (pending.restore) return await pending.restore.promise
        return { ok: true, restored: 0, undoId: undefined }
      },
      undo: async (undoId) => {
        calls.undo.push(undoId)
        if (pending.undo) return await pending.undo.promise
        return { ok: true, restored: 0 }
      }
    }
  }
  const yan = new Proxy(real, {
    get(target, prop) {
      if (prop in target) return target[prop]
      return async () => undefined
    }
  })
  return { yan, calls, pending }
}

function installWindow(yan) {
  globalThis.window = {
    yan,
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { href: 'http://localhost/' }
  }
}

const REACT_SHIM = `${REACT_SHIM_CORE}export function useInsertionEffect() {}
export function useMemo(fn) { return fn() }
export function useCallback(fn) { return fn }
export function useSyncExternalStore(_sub, getSnapshot) { return getSnapshot() }
export function useDebugValue() {}
export function useContext(ctx) { return ctx && '__value' in ctx ? ctx.__value : null }
export function createContext(value) { return { __isContext: true, __value: value, Provider: (p) => (p ? p.children : null), Consumer: (p) => (p && typeof p.children === 'function' ? p.children(value) : null) } }
export function createElement(type, props, ...children) { const out = props ? { ...props } : {}; if (children.length) out.children = children.length === 1 ? children[0] : children; return { type, props: out, key: out.key === undefined ? null : out.key } }
export function isValidElement(el) { return !!el && typeof el === 'object' && 'type' in el && 'props' in el }
export default { Fragment, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useSyncExternalStore, useDebugValue, useId, useContext, createContext, createElement, forwardRef, memo, isValidElement }
`

const I18N_STUB = `export function useT(){ return (k) => String(k) }
export function useI18n(){ return { lang: 'zh-CN', t:(k)=>String(k) } }
export function translate(_l,k){ return String(k) }`

const UI_STUB_FOR_DIALOG = `export function ModalOverlay(props){ return props.children }
export function Modal(props){ return props.children }
export function Dialog(props){ return props.children }
Dialog.__stub='dialog'
export function Button(props){ return null }
Button.__stub='button'
Button.__calls=[]
export function IconButton(){ return null }
export function Badge(){ return null }
export function Notice(props){ return props.children ?? null }`

function abs(rel) {
  return normalize(resolve(ROOT, rel))
}

function makeStubPlugin(rawMap) {
  const paths = { 'src/renderer/src/features/session/web-search/citations.tsx': 'export function WebSearchTurnProvider(p){ return p.children }\nexport function CitationLink(){ return null }\nexport function useCitation(){ return null }\nexport function useCitationIndex(){ return null }', 'src/renderer/src/features/session/web-search/SearchStep.tsx': 'export function SearchStepView(p){ return p.children }', 'src/renderer/src/ui/FileTypeIcon.tsx': 'export function FileTypeIcon(){ return null }', 'src/renderer/src/ui/FileCard.tsx': 'export function FileCard(){ return null }', ...rawMap }
  return rendererStubPlugin({ name: 'v3-rewind-stubs', root: ROOT, paths, patch: __patch })
}

function buildOne(outdir, name, entrySource, rawStubMap, shims) {
  return bundleRendererTestEntry(join(outdir, name + '-entry.ts'), entrySource, join(outdir, name + '-bundle.mjs'), makeStubPlugin(rawStubMap), {
    mainFields: ['module', 'main'],
    conditions: ['import', 'default'],
    define: RENDERER_TEST_DEFINES,
    alias: { react: shims.react, 'react/jsx-runtime': shims.jsx, 'react/jsx-dev-runtime': shims.jsx }
  })
}

async function buildAll(outdir) {
  const shims = await writeRendererShims(outdir, REACT_SHIM)

  const turnOut = await buildOne(
    outdir,
    'turn',
    `export { TurnView } from '${posix(abs('src/renderer/src/features/session/TurnView.tsx'))}'
export { useStore } from '${posix(abs('src/renderer/src/state/store.ts'))}'
export { createTurnProjector } from '${posix(abs('src/shared/turns.ts'))}'
export { textFingerprint } from '${posix(abs('src/shared/checkpoints.ts'))}'
`,
    {
      'src/renderer/src/features/session/Markdown.tsx': `export function Markdown(){ return null }`,
      'src/renderer/src/features/session/MessageParts.tsx': `export function TurnArtifacts(){ return null }`,
      'src/renderer/src/features/session/Thinking.tsx': `export function ThinkingLine(){ return null }\nexport function ThinkingAside(){ return null }`,
      'src/renderer/src/features/session/ToolSteps.tsx': `import { createContext } from 'react'\nexport function ToolSteps(){ return null }\nexport const ToolTallyScope = createContext(false)`,
      'src/renderer/src/features/session/Image.tsx': `export function MessageImage(){ return null }`,
      'src/renderer/src/features/session/text.ts': `export function useSessionText(){ return (k)=>String(k) }\nexport function sessionText(_l,k){ return String(k) }`,
      'src/renderer/src/features/session/SubagentReview.tsx': `export function SubagentReview(){ return null }`,
      'src/renderer/src/features/session/BranchTree.tsx': `export function BranchTree(){ return null }`,
      'src/renderer/src/features/session/Icon.tsx': `export function Icon(){ return null }`,
      'src/renderer/src/i18n/index.tsx': I18N_STUB,
      'src/renderer/src/ui/index.ts': `export function IconButton(){ return null }\nexport function Button(){ return null }\nexport function Badge(){ return null }\nexport function ShimmerText(props){ return [props.lead ?? null, props.children] }\nexport function CompletionSweep(){ return null }\nexport function Notice(props){ return props.children ?? null }\nexport function ProgressBar(){ return null }\nexport function Card(props){ return props.children ?? null }\nexport function SegmentedControl(){ return null }\nexport function StatusDot(){ return null }\nexport function StatusSlot(props){ return props.children ?? null }`,
      'src/renderer/src/features/session/run-status.ts': `export function useRunProgress(){ return null }\nexport function useWorkingLine(){ return null }`,
      'src/renderer/src/lib/fork.ts': `export async function forkFromText(){ globalThis.__V3_FORK_CALLED = (globalThis.__V3_FORK_CALLED ?? 0) + 1 }\nexport async function forkAt(){ globalThis.__V3_FORK_CALLED = (globalThis.__V3_FORK_CALLED ?? 0) + 1 }`
    },
    shims
  )

  const rewindOut = await buildOne(
    outdir,
    'rewind',
    `export { RewindDialogV3 } from '${posix(abs('src/renderer/src/features/session/RewindDialogV3.tsx'))}'
export { useStore } from '${posix(abs('src/renderer/src/state/store.ts'))}'
`,
    {
      'src/renderer/src/i18n/index.tsx': I18N_STUB,
      'src/renderer/src/ui/index.ts': UI_STUB_FOR_DIALOG
    },
    shims
  )

  return { turnOut, rewindOut }
}


function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  return textOf(node.props?.children)
}

const byTestId = (tree, id) => collect(tree, (el) => el.props?.['data-testid'] === id)
const buttonByTestId = (tree, id) => collect(tree, (el) => el.type?.__stub === 'button' && el.props?.['data-testid'] === id)
const buttons = (tree) => collect(tree, (el) => el.type?.__stub === 'button')
const domButtons = (tree) => collect(tree, (el) => el.type === 'button')

const USER_TEXT = '把登录改成 PKCE'
const USER_TS = 1_700_000_000_000

function checkpointRecord(over = {}) {
  return {
    id: 'cp-1',
    sessionKey: 'sess-a',
    at: USER_TS,
    textHash: '',
    preview: USER_TEXT,
    kind: 'turn',
    ...over
  }
}

async function main() {
  installGlobals()
  const { yan, calls, pending } = makeYan()
  installWindow(yan)

  const outdir = await mkdtemp(join(tmpdir(), 'yan-v3-rewind-'))
  let turnBundle
  let rewindBundle
  try {
    const built = await buildAll(outdir)
    turnBundle = await import(pathToFileURL(built.turnOut).href)
    rewindBundle = await import(pathToFileURL(built.rewindOut).href)
  } catch (err) {
    process.stderr.write(`\n[bundle 失败] ${err && err.stack ? err.stack : err}\n`)
    await rm(outdir, { recursive: true, force: true })
    process.exit(1)
  }

  const rt = makeHookRuntime()
  globalThis.__V3_HOOKS = rt

  const { TurnView, useStore: turnStore, createTurnProjector, textFingerprint } = turnBundle
  const project = createTurnProjector()
  const userTurn = project([{ id: 'u1', role: 'user', text: USER_TEXT, timestamp: USER_TS, entryId: 'entry-1' }]).find((t) => t.kind === 'user')

  const renderTurn = (props = {}) => {
    turnStore.setState({ session: null, messages: [], subagents: [], models: [], rewind: null })
    const el = TurnView({ turn: userTurn, ...props })
    rt.seq = 0
    return rt.render(el.type, el.props)
  }
  const actionButtons = (tree) => collect(tree, (el) => !!el.props && typeof el.props['data-testid'] === 'string')
  const rewindButton = (tree) => actionButtons(tree).find((el) => el.props['data-testid'] === 'v3-msg-rewind')
  const forkButton = (tree) => actionButtons(tree).find((el) => el.props['data-testid'] === 'v3-msg-fork')

  group('TurnView 回退入口：真实命中且归属当前活动会话才出现')
  {
    const record = checkpointRecord({ textHash: textFingerprint(USER_TEXT) })
    turnStore.setState({ checkpoints: [record] })
    const tree = renderTurn({ rewindOwner: 'sess-a' })
    ok(!!rewindButton(tree), '命中检查点 + 归属一致：可写用户回合出现「回退代码」')
    ok(!!forkButton(tree), '分叉入口仍在（代码回退与会话分支语义分离）')

    rewindButton(tree).props.onPress()
    ok(turnStore.getState().rewind?.recordId === 'cp-1', '点击回退把记录与预览交给 store.openRewind', turnStore.getState().rewind)
    ok(turnStore.getState().rewind?.preview === USER_TEXT, '预览取这条用户消息原文')
  }

  group('TurnView 回退入口：不命中 / 只读 / 归属不符一律不画')
  {
    turnStore.setState({ checkpoints: [checkpointRecord({ id: 'cp-other', textHash: textFingerprint('别的消息') })] })
    ok(!rewindButton(renderTurn({ rewindOwner: 'sess-a' })), '指纹不命中：不画')

    turnStore.setState({ checkpoints: [checkpointRecord({ textHash: textFingerprint(USER_TEXT) })] })
    ok(!rewindButton(renderTurn({ rewindOwner: 'sess-a', readOnly: true })), '只读回放：不画')

    ok(!rewindButton(renderTurn({ rewindOwner: null })), '视图失活（rewindOwner 为 null）：不画')

    turnStore.setState({ checkpoints: [checkpointRecord({ sessionKey: 'sess-b', textHash: textFingerprint(USER_TEXT) })] })
    ok(!rewindButton(renderTurn({ rewindOwner: 'sess-a' })), '记录属于别的会话（并排 owner 不符）：不画，不操作全局当前会话')
    ok(!!forkButton(renderTurn({ rewindOwner: 'sess-a' })), '即便如此，分叉入口不受影响')
  }

  const { RewindDialogV3, useStore: rewindStore } = rewindBundle
  rt.cells = []
  const renderDialog = (ownerKey, active) => rt.render(RewindDialogV3, { ownerKey, active })

  group('RewindDialogV3：预览 → 确认 → 撤销走通，失败给文案')
  {
    rewindStore.setState({ rewind: { recordId: 'cp-1', preview: USER_TEXT } })
    pending.preview = defer()
    let tree = renderDialog('A', true)
    ok(calls.preview.includes('cp-1'), '打开时用记录 id 调 preview', calls.preview)
    pending.preview.resolve({ ok: true, changes: [{ path: 'src/a.ts', status: 'M' }, { path: 'src/b.ts', status: 'A' }], total: 2 })
    await flush()
    tree = renderDialog('A', true)
    const files = byTestId(tree, 'rewind-files')
    ok(files.length === 1, '预览就绪：列出会改的文件', files.length)
    const confirm = buttonByTestId(tree, 'rewind-confirm')
    ok(confirm.length === 1, '有改动：出现「回退代码」确认按钮')

    pending.restore = defer()
    confirm[0].props.onPress()
    ok(calls.restore.includes('cp-1'), '确认后调 restore(recordId)', calls.restore)
    pending.restore.resolve({ ok: true, restored: 2, undoId: 'undo-1' })
    await flush()
    tree = renderDialog('A', true)
    ok(buttonByTestId(tree, 'rewind-undo').length === 1, '恢复成功：出现「撤销这次回退」')

    pending.undo = defer()
    buttonByTestId(tree, 'rewind-undo')[0].props.onPress()
    ok(calls.undo.includes('undo-1'), '撤销调 undo(undoId)', calls.undo)
    pending.undo.resolve({ ok: true, restored: 2 })
    await flush()
    tree = renderDialog('A', true)
    ok(buttonByTestId(tree, 'rewind-undo').length === 0, '撤销后不再显示撤销按钮')
    const done = buttonByTestId(tree, 'rewind-done')
    ok(done.length === 1, '完成态有稳定的收尾按钮（testid 可点）')
    done[0].props.onPress()
    ok(rewindStore.getState().rewind === null, '点收尾按钮关闭对话框')
    pending.preview = null
    pending.restore = null
    pending.undo = null
  }

  group('RewindDialogV3：预览失败给出错误、不显示确认')
  {
    rewindStore.setState({ rewind: { recordId: 'cp-err', preview: USER_TEXT } })
    pending.preview = defer()
    renderDialog('A', true)
    pending.preview.resolve({ ok: false, error: '没有活动会话', changes: [], total: 0 })
    await flush()
    const tree = renderDialog('A', true)
    ok(buttonByTestId(tree, 'rewind-confirm').length === 0, '预览失败：不出现确认按钮')
    const notice = collect(tree, (el) => el.props?.['tone'] === 'fail' && textOf(el).includes('没有活动会话'))
    ok(notice.length === 1, '预览失败：有可见的状态提示', notice.length)
    const noticeSrc = await readFile(join(ROOT, 'src/renderer/src/ui/Notice.tsx'), 'utf8')
    ok(noticeSrc.includes("role ?? (tone === 'fail' ? 'alert'"), '失败提示经 Notice 原语给出 alert 语态')
    pending.preview = null
  }

  group('RewindDialogV3：会话切换 / 视图失活立即关闭，迟到响应不覆盖新记录')
  {
    const previewCp1 = defer()
    pending.preview = previewCp1
    rewindStore.setState({ rewind: { recordId: 'cp-1', preview: USER_TEXT } })
    renderDialog('A', true)
    renderDialog('B', true)
    renderDialog('B', true)
    ok(rewindStore.getState().rewind === null, '视图键变化：关闭对话框、清空 rewind', rewindStore.getState().rewind)

    const previewCp2 = defer()
    pending.preview = previewCp2
    rewindStore.setState({ rewind: { recordId: 'cp-2', preview: USER_TEXT } })
    renderDialog('B', true)
    ok(calls.preview.includes('cp-2'), '重新打开对 cp-2 发起预览', calls.preview)

    previewCp1.resolve({ ok: true, changes: [{ path: 'old.ts', status: 'M' }], total: 1 })
    await flush()
    let tree = renderDialog('B', true)
    ok(byTestId(tree, 'rewind-files').length === 0, '迟到的旧记录响应不改状态（未显示旧文件）', byTestId(tree, 'rewind-files').length)

    previewCp2.resolve({ ok: true, changes: [{ path: 'new.ts', status: 'A' }], total: 1 })
    await flush()
    tree = renderDialog('B', true)
    const paths = collect(tree, (el) => el.props?.className === 'rewind-path')
    ok(byTestId(tree, 'rewind-files').length === 1, 'cp-2 的响应正常显示')
    ok(paths.length === 1 && paths[0].props.children === 'new.ts', '显示的是新记录的文件，不是迟到的旧文件', paths.map((e) => e.props.children))
    pending.preview = null

    rewindStore.setState({ rewind: { recordId: 'cp-3', preview: USER_TEXT } })
    pending.preview = defer()
    renderDialog('A', true)
    renderDialog('A', false)
    renderDialog('A', false)
    ok(rewindStore.getState().rewind === null, '视图失活（active=false）：关闭对话框', rewindStore.getState().rewind)
    pending.preview.resolve({ ok: true, changes: [], total: 0 })
    await flush()
    pending.preview = null
  }

  await rm(outdir, { recursive: true, force: true })

  process.stdout.write(`\n${report.fail === 0 ? '全部通过' : '有失败项'}：${report.pass} 通过 / ${report.fail} 失败\n`)
  process.exit(report.fail === 0 ? 0 : 1)
}

main().catch((err) => {
  process.stderr.write(`\n[未捕获] ${err && err.stack ? err.stack : err}\n`)
  process.exit(1)
})

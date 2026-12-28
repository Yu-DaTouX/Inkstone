#!/usr/bin/env node
import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { parseHTML } from 'linkedom'
import { transformSync } from 'oxc-transform-react'

// 发布包经 React Compiler 编译，未编译的源码复现不了 hook 被缓存跳过的问题，这里必须先过同一个编译器。
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const AMBIENT = join(ROOT, 'src/renderer/src/features/ambient')
const dir = await mkdtemp(join(ROOT, 'node_modules', '.test-window-gradient-'))
const outfile = join(dir, 'gradient.mjs')

const STUBS = {
  store: 'const state = { settings: {} }; export const useStore = (pick) => pick(state)',
  gl: 'export const createGradientRenderer = () => { globalThis.__gl.created++; return { resize() {}, draw() {}, setParams(p) { globalThis.__gl.params = p }, pointer() {}, trailAlive: () => false, dispose() { globalThis.__gl.disposed++ } } }'
}
const compiled = {
  name: 'react-compiler',
  setup(b) {
    b.onResolve({ filter: /state\/store$/ }, () => ({ path: 'store', namespace: 'stub' }))
    b.onResolve({ filter: /window-gradient-gl$/ }, () => ({ path: 'gl', namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: STUBS[path], loader: 'js' }))
    b.onLoad({ filter: /src[\\/]renderer[\\/].*\.tsx?$/ }, async ({ path }) => {
      const result = transformSync(path, await readFile(path, 'utf8'), { jsx: 'preserve', reactCompiler: { panicThreshold: 'none' } })
      assert.equal(result.fatal, false, `${path} 编译失败`)
      return { contents: result.code, loader: 'tsx', resolveDir: dirname(path) }
    })
  }
}

try {
  await build({
    stdin: {
      contents: `
        export { default as Backdrop } from './WindowGradientBackdrop'
        export { setGradientPreview } from './window-gradient'
        export { useApprovalSlotClaimed, useClaimApprovalSlot } from '../session/approval-slot'`,
      resolveDir: AMBIENT,
      loader: 'ts'
    },
    bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', outfile, logLevel: 'error',
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react/compiler-runtime'],
    loader: { '.css': 'empty' }, plugins: [compiled]
  })

  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>')
  const { document } = window
  let visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  document.hasFocus = () => false
  const timers = new Map()
  let nextTimer = 1
  window.setTimeout = (run, ms) => { timers.set(nextTimer, { run, ms }); return nextTimer++ }
  window.clearTimeout = (id) => { timers.delete(id) }
  globalThis.window = window
  globalThis.document = document
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  globalThis.__gl = { created: 0, disposed: 0, params: null }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true

  const React = (await import('react')).default
  const { createRoot } = await import('react-dom/client')
  const { act } = React
  const { Backdrop, setGradientPreview, useApprovalSlotClaimed, useClaimApprovalSlot } = await import(pathToFileURL(outfile).href)

  const crashes = []
  const root = createRoot(document.getElementById('root'), { onUncaughtError: (error) => crashes.push(error.message) })
  const settle = async (run) => {
    await act(async () => { run() })
    assert.deepEqual(crashes, [], `重渲染时崩溃：${crashes[0]}`)
  }
  const setVisibility = (next) => settle(() => {
    visibility = next
    document.dispatchEvent(new window.Event('visibilitychange'))
  })
  const canvas = () => document.querySelector('.v3-window-gradient__canvas')

  await settle(() => root.render(React.createElement(Backdrop)))
  assert.ok(canvas(), '首次显示应有画布')
  assert.equal(globalThis.__gl.created, 1)

  await setVisibility('hidden')
  const release = [...timers.values()].find((timer) => timer.ms === 10_000)
  assert.ok(release, '隐藏后应安排释放 WebGL')
  await settle(() => release.run())
  assert.equal(canvas(), null, '隐藏满 10 秒应释放画布')
  assert.equal(globalThis.__gl.disposed, 1)

  await setVisibility('visible')
  assert.ok(canvas(), '切回前台应恢复画布')
  assert.equal(globalThis.__gl.created, 2)
  process.stdout.write('  ✓ 隐藏后切回，渐变背景恢复且不崩溃\n')

  await settle(() => setGradientPreview({ from: '#123456' }))
  assert.equal(globalThis.__gl.params.from, '#123456', '调色预览应实时生效')
  await settle(() => setGradientPreview(null))
  assert.notEqual(globalThis.__gl.params.from, '#123456', '取消预览应回到已保存的颜色')
  process.stdout.write('  ✓ 调色预览实时生效并可撤回\n')

  let claimed
  const Claimer = ({ id }) => { useClaimApprovalSlot(id); return null }
  const Reader = () => { claimed = useApprovalSlotClaimed('a'); return null }
  const slot = (id) => settle(() => root.render(React.createElement(React.Fragment, null, React.createElement(Claimer, { id }), React.createElement(Reader))))
  await slot(null)
  assert.equal(claimed, false)
  await slot('a')
  assert.equal(claimed, true, '审批被行内卡片接管后，浮层应让位')
  await slot(null)
  assert.equal(claimed, false, '行内卡片撤下后，浮层应恢复')
  process.stdout.write('  ✓ 审批占位变化能及时反映\n')

  await act(async () => root.unmount())
} finally {
  await rm(dir, { recursive: true, force: true })
}

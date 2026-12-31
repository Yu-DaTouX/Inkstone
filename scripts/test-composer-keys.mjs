import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { importTestOutput } from './lib/test-bundle.mjs'

const reactCjs = createRequire(import.meta.url)('react')
const syncStore = reactCjs.useSyncExternalStore
reactCjs.useSyncExternalStore = (subscribe, get) => syncStore(subscribe, get, get)
const { createElement } = await import('react')
const { renderToStaticMarkup } = await import('react-dom/server')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const posix = (p) => p.replace(/\\/g, '/')

const source = fileURLToPath(new URL('../src/renderer/src/features/composer/composer-keys.ts', import.meta.url))
const result = await build({ entryPoints: [source], bundle: true, write: false, platform: 'node', format: 'esm' })
const { planComposerKey, isComposingKey, createCompositionGuard, POST_COMPOSITION_GUARD_MS, swallowStrayEnter, swallowsPendingCompletionKey, roundRunningOf, viewRunnerRunning } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
)

const event = (key, mods = {}) => ({
  key,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  defaultPrevented: false,
  nativeEvent: {},
  preventDefault() {},
  ...mods
})

const base = {
  running: false,
  compacting: false,
  sendKey: 'auto',
  hasText: false,
  hasAttachments: false,
  lastEsc: 0,
  now: 1000,
  completionHandled: false
}

const plan = (key, mods = {}, overrides = {}) => planComposerKey({ ...base, ...overrides, event: event(key, mods) })

assert.deepEqual(plan('Enter'), { action: 'steer', preventDefault: true, lastEsc: 0 }, '空闲 Enter 发送并阻止换行')
assert.deepEqual(
  plan('Enter', {}, { sendKey: 'ctrlEnter' }),
  { action: 'newline', preventDefault: false, lastEsc: 0 },
  '发送键改为 Ctrl+Enter 时，空闲 Enter 走换行'
)
assert.equal(plan('Enter', { ctrlKey: true }, { sendKey: 'ctrlEnter' }).action, 'steer', 'Ctrl+Enter 仍然发送')
assert.equal(plan('Enter', { metaKey: true }, { sendKey: 'ctrlEnter' }).action, 'steer', 'Cmd+Enter 也发送')

assert.deepEqual(plan('Enter', { shiftKey: true }), { action: 'newline', preventDefault: false, lastEsc: 0 }, 'Shift+Enter 换行且不拦截')
assert.deepEqual(
  plan('Enter', { shiftKey: true }, { running: true }),
  { action: 'newline', preventDefault: false, lastEsc: 0 },
  '运行中 Shift+Enter 仍是换行'
)

assert.deepEqual(plan('Enter', {}, { running: true }), { action: 'steer', preventDefault: true, lastEsc: 0 }, '运行中 Enter 插话')
assert.equal(plan('Enter', { altKey: true }, { running: true }).action, 'followUp', '运行中 Alt+Enter 排队')
assert.equal(plan('Enter', {}, { running: true, compacting: true }).action, 'followUp', '压缩中 Enter 排队')
assert.equal(plan('Enter', { ctrlKey: true }, { running: true }).action, 'steer', '运行中 Ctrl+Enter 仍按插话（排队只认 Ctrl+Q）')

assert.deepEqual(
  plan('q', { ctrlKey: true }, { running: true }),
  { action: 'followUp', preventDefault: true, lastEsc: 0 },
  '运行中 Ctrl+Q 排队'
)
assert.equal(plan('Q', { ctrlKey: true }, { running: true }).action, 'followUp', 'Ctrl+Shift+Q 以外的大写 Q 也命中')
assert.equal(plan('q', { ctrlKey: true }).action, 'none', '空闲 Ctrl+Q 不动作')
assert.equal(plan('q', { ctrlKey: true, shiftKey: true }, { running: true }).action, 'none', 'Ctrl+Shift+Q 不命中排队')
assert.equal(plan('q', { ctrlKey: true, altKey: true }, { running: true }).action, 'none', 'Ctrl+Alt+Q 不命中排队')
assert.equal(plan('q', { ctrlKey: true, metaKey: true }, { running: true }).action, 'none', 'Ctrl+Meta+Q 不命中排队')

assert.deepEqual(
  plan('Escape', {}, { running: true }),
  { action: 'armAbort', preventDefault: true, lastEsc: 1000 },
  '运行中空输入第一次 Esc 只记时间'
)
assert.deepEqual(
  plan('Escape', {}, { running: true, lastEsc: 800 }),
  { action: 'abort', preventDefault: true, lastEsc: 0 },
  '500ms 内第二次 Esc 中止并清零'
)
assert.equal(plan('Escape', {}, { running: true, lastEsc: 500 }).action, 'armAbort', '满 500ms 不触发中止')
assert.equal(plan('Escape', {}, { running: true, hasText: true }).action, 'none', '有正文时 Esc 不中止')
assert.equal(plan('Escape', {}, { running: true, hasAttachments: true }).action, 'none', '有附件时 Esc 不中止')
assert.equal(plan('Escape').action, 'none', '空闲 Esc 交给全局处理')
assert.equal(plan('Escape', {}, { running: true }).preventDefault, true, '第一次 Esc 也阻止默认（沿用现有行为）')

assert.equal(plan('Enter', {}, { completionHandled: true }).action, 'none', '补全菜单消费的回车不再发送')
assert.equal(plan('Enter', { defaultPrevented: true }).action, 'none', '已被阻止的按键不重复处理')
assert.equal(plan('Enter', {}, { running: true, completionHandled: true }).preventDefault, false, '菜单消费时不再 preventDefault')

assert.equal(isComposingKey(event('Enter', { nativeEvent: { isComposing: true } })), true, 'isComposing 判定为输入法组合中')
assert.equal(isComposingKey(event('Enter', { nativeEvent: { keyCode: 229 } })), true, 'keyCode 229 判定为输入法组合中')
assert.equal(isComposingKey(event('Enter')), false, '普通按键不是组合中')
assert.equal(plan('Enter', { nativeEvent: { isComposing: true } }).action, 'none', '输入法组合中回车不发送')
assert.equal(plan('Escape', { nativeEvent: { keyCode: 229 } }, { running: true }).action, 'none', '输入法组合中 Esc 不中止')

assert.equal(plan('a').action, 'none', '普通字符不做策略处理')
assert.equal(plan('ArrowDown').action, 'none', '方向键交给补全菜单')

const stray = (mods = {}, opts = {}) =>
  swallowStrayEnter({ event: event('Enter', mods), until: 1500, now: 1000, plainEnterSends: true, ...opts })

assert.equal(stray(), true, '聚焦后 500ms 窗口内的回车被吞掉')
assert.equal(stray({}, { now: 1500 }), false, '满 500ms 后回车恢复正常发送')
assert.equal(stray({}, { now: 1600 }), false, '窗口外回车正常发送')
assert.equal(stray({ shiftKey: true }), false, 'Shift+Enter 不受保护影响')
assert.equal(stray({ altKey: true }), false, 'Alt+Enter 不受保护影响')
assert.equal(stray({ nativeEvent: { isComposing: true } }), false, '输入法组合确认的 Enter 不吞')
assert.equal(stray({ nativeEvent: { keyCode: 229 } }), false, 'keyCode 229 的 Enter 不吞')
assert.equal(stray({ nativeEvent: { repeat: true } }, { now: 9000 }), true, '连发的回车即使窗口外也吞')
assert.equal(stray({ nativeEvent: { repeat: true }, shiftKey: true }), false, '连发的 Shift+Enter 仍是换行')
assert.equal(stray({}, { plainEnterSends: false }), false, '发送键为 Ctrl+Enter 时普通回车走换行，不吞')
assert.equal(stray({ ctrlKey: true }, { plainEnterSends: false }), true, 'Ctrl+Enter 在窗口内仍被吞')
assert.equal(
  swallowStrayEnter({ event: event('a'), until: 1500, now: 1000, plainEnterSends: true }),
  false,
  '非回车键不受保护影响'
)

assert.equal(swallowsPendingCompletionKey('Enter'), true, '补全菜单加载中时回车被吞，不发半截命令')
assert.equal(swallowsPendingCompletionKey('Tab'), true, '补全菜单加载中时 Tab 被吞')
assert.equal(swallowsPendingCompletionKey('ArrowDown'), false, '方向键不在加载中时被吞')
assert.equal(swallowsPendingCompletionKey('a'), false, '普通字符不被吞')

assert.equal(roundRunningOf({ runnerRunning: true }), true, '回合运行中算「在跑」')
assert.equal(
  roundRunningOf({ runnerRunning: false, isStreaming: true }),
  true,
  '渲染实例还没报 running 但已在流式时也算「在跑」（回合起步那一帧）'
)
assert.equal(roundRunningOf({ runnerRunning: false, isCompacting: true }), true, '压缩中算「在跑」')
assert.equal(roundRunningOf({ runnerRunning: false, isStreaming: false }), false, '空闲不算「在跑」')

const runners = [{ id: 'r1', runId: 'r1', sessionId: 'old', running: true }]
assert.equal(viewRunnerRunning({ runners, activeRunnerId: 'r1', peekedSessionId: 'old' }), true, '正在看的会话在跑')
assert.equal(viewRunnerRunning({ runners, activeRunnerId: 'r1', peekedSessionId: 'new' }), false, '切到别的会话、新会话还没激活时不沿用旧会话的运行态')
assert.equal(viewRunnerRunning({ runners, activeRunnerId: 'r1', peekedSessionId: null }), true, '没有在看的会话 id 时按活动实例判断')
assert.equal(viewRunnerRunning({ runners: [{ id: 'r2', running: true }], activeRunnerId: 'r2', peekedSessionId: 'x' }), true, '新会话实例还没有 id 时按活动实例判断')

// B2 #6: 输入法守卫（300ms 窗口、普通按键复位、ctrlEnter 不拦普通 Enter 换行）
assert.equal(POST_COMPOSITION_GUARD_MS, 300, '输入法守卫拦截时长保持 300 毫秒')

{
  const guard = createCompositionGuard()
  guard.markCompositionEnd(1000)
  assert.equal(guard.shouldBlockEnter(event('Enter'), 1299), true, '300ms 窗口内紧跟 compositionend 的普通 Enter 被拦截')
  assert.equal(guard.shouldBlockEnter(event('Enter'), 1300), false, '拦截一次后不再重复拦截')

  guard.markCompositionEnd(2000)
  assert.equal(guard.shouldBlockEnter(event('Enter'), 2300), false, '满 300ms 后不再拦截')

  // 收到其他普通按键后守卫复位，随后的真实 Enter 放行
  for (const [key, mods] of [['?', { shiftKey: true }], ['.', {}], ['a', {}], ['Backspace', {}], ['ArrowLeft', {}]]) {
    guard.markCompositionEnd(3000)
    assert.equal(guard.shouldBlockEnter(event(key, mods), 3050), false, `普通按键 ${key} 本身不拦`)
    assert.equal(guard.shouldBlockEnter(event('Enter'), 3100), false, `收到普通按键 ${key} 后守卫复位，窗口内后续 Enter 不被吞`)
  }

  // 仅修饰键本身或输入法组合键不复位守卫
  for (const key of ['Shift', 'Control', 'Alt', 'Meta']) {
    guard.markCompositionEnd(4000)
    assert.equal(guard.shouldBlockEnter(event(key), 4050), false, `修饰键 ${key} 本身不拦`)
    assert.equal(guard.shouldBlockEnter(event('Enter'), 4100), true, `纯修饰键 ${key} 不复位守卫，紧随的虚假 Enter 仍被拦`)
  }

  // plainEnterSends=false（ctrlEnter 模式）时不拦普通 Enter 换行
  guard.markCompositionEnd(5000)
  assert.equal(guard.shouldBlockEnter(event('Enter'), 5050, false), false, 'ctrlEnter 模式下不拦普通 Enter 换行')
}

// 集成验证 ComposerV3.onKeyDown 在 sendKey=ctrlEnter 时不拦 compositionend 后的普通 Enter，在 sendKey=auto 时仍拦截并在普通按键后复位
{
  const prevGlobals = {
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    screen: globalThis.screen,
    getComputedStyle: globalThis.getComputedStyle,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame
  }
  const storage = new Map()
  globalThis.localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)) },
    removeItem: (k) => { storage.delete(String(k)) },
    clear: () => storage.clear(),
    key: () => null,
    length: 0
  }
  globalThis.window = globalThis
  globalThis.HTMLElement = class { focus() {} }
  globalThis.screen = { width: 1440, height: 900, angle: 0, orientation: { angle: 0, addEventListener() {}, removeEventListener() {} } }
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' })
  globalThis.window.addEventListener = () => undefined
  globalThis.window.removeEventListener = () => undefined
  globalThis.document = { readyState: 'complete', addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [], activeElement: null }
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)

  let editorProps = null
  globalThis.__composerTestEditorProps = (props) => { editorProps = props }
  await mkdir(join(ROOT, '.tmp'), { recursive: true })
  const dir = await mkdtemp(join(ROOT, '.tmp', 'composer-keys-ui-'))
  try {
    const entry = join(dir, 'entry.ts')
    await writeFile(
      entry,
      `export { ComposerV3 } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/features/composer/ComposerV3.tsx')))}\n` +
        `export { useStore } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/state/store.ts')))}\n` +
        `export { I18nProvider } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/i18n/index.tsx')))}\n`
    )
    const editorCapturePlugin = {
      name: 'editor-capture',
      setup(b) {
        b.onResolve({ filter: /\?url/ }, (args) => ({ path: args.path, namespace: 'url-stub' }))
        b.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({ loader: 'js', contents: 'export default ""' }))
        b.onResolve({ filter: /^\.\/ComposerEditor$/ }, (args) =>
          /[\\/]ComposerV3\.tsx$/.test(args.importer) ? { path: 'editor-stub', namespace: 'editor-stub' } : undefined
        )
        b.onLoad({ filter: /.*/, namespace: 'editor-stub' }, () => ({
          loader: 'js',
          contents: `
            import { forwardRef, createElement } from 'react'
            export const ComposerEditor = forwardRef((props, _ref) => {
              globalThis.__composerTestEditorProps(props)
              return createElement('div', { 'data-testid': 'composer-editor-stub' })
            })
          `
        }))
      }
    }
    const mod = await importTestOutput({
      entryPoints: [entry],
      outfile: join(dir, 'bundle.mjs'),
      tsconfig: resolve(ROOT, 'tsconfig.web.json'),
      logLevel: 'silent',
      jsx: 'automatic',
      loader: { '.json': 'json', '.css': 'empty' },
      plugins: [editorCapturePlugin],
      external: ['react', 'react-dom', 'react-dom/server', 'react-aria-components', 'react-aria', 'react-stately', '@react-aria/*', '@react-stately/*', '@react-types/*', '@phosphor-icons/react', '@base-ui/react', '@base-ui/react/*']
    })
    globalThis.window.yan = {
      antigravity: { discover: async () => null },
      listRunners: async () => [],
      listModels: async () => [],
      listCommands: async () => []
    }
    const mount = (sendKey) => {
      editorProps = null
      mod.useStore.setState({
        ...mod.useStore.getInitialState(),
        session: { sessionId: 's1', cwd: 'C:/work', model: { provider: 'anthropic', id: 'claude-sonnet-4' } },
        settings: { cwd: 'C:/work', projects: [], sendKey }
      })
      renderToStaticMarkup(createElement(mod.I18nProvider, { lang: 'zh-CN' }, createElement(mod.ComposerV3)))
      assert.ok(editorProps && typeof editorProps.onKeyDown === 'function' && typeof editorProps.onCompositionChange === 'function', '捕获到 ComposerEditor 回调')
      return editorProps
    }

    // ctrlEnter 模式：compositionend 后紧跟普通 Enter 不应被 preventDefault 吞掉
    const ctrlEditor = mount('ctrlEnter')
    ctrlEditor.onCompositionChange(true)
    ctrlEditor.onCompositionChange(false)
    let prevented = false
    ctrlEditor.onKeyDown(event('Enter', { preventDefault() { prevented = true } }))
    assert.equal(prevented, false, 'ComposerV3 在 sendKey=ctrlEnter 时不吞掉 compositionend 后的普通 Enter 换行')

    // auto 模式：compositionend 后紧跟虚假 Enter 被拦，收到普通按键后再按 Enter 不被守卫拦截
    const autoEditor = mount('auto')
    autoEditor.onCompositionChange(true)
    autoEditor.onCompositionChange(false)
    let blocked = false
    autoEditor.onKeyDown(event('Enter', { preventDefault() { blocked = true } }))
    assert.equal(blocked, true, 'ComposerV3 在 sendKey=auto 时拦截 compositionend 后紧跟的虚假 Enter')

    // Ctrl+Enter 配置只在空闲时让普通回车换行。运行中普通回车仍可能发送插话。
    const sent = []
    mod.useStore.setState({
      session: { sessionId: 's1', isStreaming: true, model: { provider: 'anthropic', id: 'claude-sonnet-4' } },
      settings: { cwd: 'C:/work', projects: [], sendKey: 'ctrlEnter' },
      attachments: [{ id: 'f', kind: 'file', path: 'C:/work/f.txt', name: 'f.txt', size: 1 }],
      send: async (text, images, mode) => { sent.push(mode); return true }
    })
    renderToStaticMarkup(createElement(mod.I18nProvider, { lang: 'zh-CN' }, createElement(mod.ComposerV3)))
    editorProps.onCompositionChange(true)
    editorProps.onKeyDown(event('Enter', { nativeEvent: { isComposing: true } }))
    assert.deepEqual(sent, [])
    editorProps.onCompositionChange(false)
    editorProps.onKeyDown(event('Enter'))
    assert.deepEqual(sent, [], '运行中即便设置 Ctrl+Enter，选字紧随的普通回车也不能把附件作为插话发出')
  } finally {
    delete globalThis.__composerTestEditorProps
    Object.assign(globalThis, prevGlobals)
    await rm(dir, { recursive: true, force: true })
  }
}

console.log('输入框键位策略：发送/换行/排队/双击中止/IME 与补全消费检查通过')

#!/usr/bin/env node
import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const dir = await mkdtemp(join(tmpdir(), 'yan-session-visual-'))

async function load(name, entry, external = []) {
  const outfile = join(dir, `${name}.mjs`)
  await build({ entryPoints: [join(ROOT, entry)], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error', external })
  return import(pathToFileURL(outfile).href)
}

const caret = await load('typing-caret', 'src/shared/typing-caret.ts')
const follow = await load('scroll-follow', 'src/renderer/src/features/session/scroll-follow.ts')
const position = await load('scroll-position', 'src/renderer/src/features/session/scroll-position.ts')
const disclosure = await load('disclosure-scroll', 'src/renderer/src/ui/disclosure-scroll.ts')
const tailHold = await load('stream-tail-hold', 'src/renderer/src/features/session/stream-tail-hold.ts')
const streamFloor = await load('stream-floor', 'src/renderer/src/features/session/stream-floor.ts')
const receipt = await load('question-receipt', 'src/renderer/src/features/session/question-receipt.ts')
const mdKey = await load('markdown-cache-key', 'src/renderer/src/features/session/markdown-cache-key.ts')
const highlight = await load('code-highlight', 'src/renderer/src/lib/code-highlight.ts')
const math = await load('markdown-math', 'src/renderer/src/features/session/markdown-math.ts', ['remark-math', 'rehype-katex', 'katex', 'katex/*'])
await rm(dir, { recursive: true, force: true })

let pass = 0
function check(label, fn) {
  fn()
  pass += 1
  process.stdout.write(`  ✓ ${label}\n`)
}

check('收起：只把视口上方且仍为收起态的标题带回视口', () => {
  const previous = globalThis.requestAnimationFrame
  const frames = []
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length }
  try {
    const stream = { scrollTop: 100, getBoundingClientRect: () => ({ top: 10 }) }
    const head = { isConnected: true, expanded: 'true', top: -80, closest: () => stream, getBoundingClientRect() { return { top: this.top } }, getAttribute() { return this.expanded } }
    disclosure.revealCollapsedHeader(head)
    assert.equal(frames.length, 1)
    head.expanded = 'false'
    frames.shift()()
    assert.equal(stream.scrollTop, 10)
    head.top = 20
    disclosure.revealCollapsedHeader(head)
    assert.equal(frames.length, 0)
    head.top = -80
    disclosure.revealCollapsedHeader(head)
    head.expanded = 'true'
    frames.shift()()
    assert.equal(stream.scrollTop, 10)
    disclosure.revealCollapsedHeader(head)
    head.expanded = 'false'
    head.isConnected = false
    frames.shift()()
    assert.equal(stream.scrollTop, 10)
    disclosure.revealCollapsedHeader(null)
  } finally {
    globalThis.requestAnimationFrame = previous
  }
})

check('历史代码块复用高亮处理器后语言别名、纯文本与超限跳过保持一致', () => {
  const make = (classes, text) => ({ type: 'root', children: [{ type: 'element', tagName: 'pre', properties: {}, children: [{ type: 'element', tagName: 'code', properties: { className: classes }, children: [{ type: 'text', value: text }] }] }] })
  for (const [classes, text] of [[['language-ts'], 'const answer: number = 42'], [['language-pwsh'], 'Get-Item .'], [['language-unknown'], 'plain'], [['language-js', 'no-highlight'], 'const value = 1'], [[], 'plain']]) {
    const fresh = make(classes, text)
    const shared = structuredClone(fresh)
    highlight.rehypeHighlight(highlight.highlightOptions)(fresh, { message() {} })
    highlight.rehypeMessageHighlight()(shared, { message() {} })
    assert.deepEqual(shared, fresh)
  }
  const tree = make(['language-js'], 'a'.repeat(highlight.HIGHLIGHT_MAX_CHARS + 1))
  highlight.rehypeMarkOversizedCode()(tree)
  highlight.rehypeMessageHighlight()(tree, { message() {} })
  assert.equal(tree.children[0].children[0].children[0].type, 'text')
})

const el = (tagName, children = [], properties = {}) => ({ type: 'element', tagName, properties, children })
const text = (value) => ({ type: 'text', value })
const hasCaret = (node) => node.children?.at(-1)?.properties?.className?.includes('v3-caret') === true

check('打字光标：跟在最后一段文字末尾，进入列表与行内元素', () => {
  const p = el('p', [text('abc'), el('strong', [text('de')]), text('\n')])
  const tree = { type: 'root', children: [el('p', [text('first')]), p, text('\n')] }
  caret.rehypeTypingCaret()(tree)
  assert.ok(hasCaret(p.children[1]))
  assert.ok(!hasCaret(tree.children[0]))
  const li = el('li', [text('item')])
  const list = { type: 'root', children: [el('ul', [text('\n'), li, text('\n')])] }
  caret.rehypeTypingCaret()(list)
  assert.ok(hasCaret(li))
  assert.equal(li.children.at(-1).children[0].value, '\u258d')
})

check('打字光标：末尾是代码块、表格或公式时不加', () => {
  for (const last of [el('pre', [el('code', [text('x')])]), el('table', [el('tr', [el('td', [text('a')])])]), el('span', [text('x')], { className: ['katex'] })]) {
    const tree = { type: 'root', children: [el('p', [last])] }
    const before = JSON.stringify(tree)
    caret.rehypeTypingCaret()(tree)
    assert.equal(JSON.stringify(tree), before)
  }
  const empty = { type: 'root', children: [text('\n')] }
  caret.rehypeTypingCaret()(empty)
  assert.equal(empty.children.length, 1)
})

check('尾部观察器：尺寸通知只排队，合并到下一帧写入，清理取消待处理帧', () => {
  const previous = { ResizeObserver: globalThis.ResizeObserver, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame, getComputedStyle: globalThis.getComputedStyle }
  const frames = new Map()
  let next = 0
  let notify
  let disconnected = false
  globalThis.ResizeObserver = class {
    constructor(callback) { notify = callback }
    observe() {}
    disconnect() { disconnected = true }
  }
  globalThis.requestAnimationFrame = (fn) => { frames.set(++next, fn); return next }
  globalThis.cancelAnimationFrame = (id) => frames.delete(id)
  globalThis.getComputedStyle = () => ({ borderTopWidth: '0', borderBottomWidth: '0', paddingTop: '0', paddingBottom: '0', marginBottom: '0' })
  try {
    let height = 200
    const tail = { style: { minHeight: '' }, lastElementChild: { getBoundingClientRect: () => ({ bottom: 100 }) }, getBoundingClientRect: () => ({ top: 0, height }) }
    const scroller = { clientHeight: 300, getBoundingClientRect: () => ({ bottom: 300 }), addEventListener() {}, removeEventListener() {} }
    const release = tailHold.holdStreamTail(scroller, () => tail)
    assert.equal(tail.style.minHeight, '200px')
    height = 180
    notify()
    notify()
    assert.equal(frames.size, 1)
    assert.equal(tail.style.minHeight, '200px')
    const frame = [...frames.values()][0]
    frames.clear()
    frame()
    assert.equal(tail.style.minHeight, '180px')
    notify()
    release()
    assert.equal(frames.size, 0)
    assert.equal(tail.style.minHeight, '')
    assert.equal(disconnected, true)
  } finally {
    Object.assign(globalThis, previous)
  }
})

check('输入框高度变化：尾部占位重新按当前底部留白测量，不保持旧输入框高度', () => {
  const previous = { ResizeObserver: globalThis.ResizeObserver, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame, getComputedStyle: globalThis.getComputedStyle }
  const frames = []
  let notify
  let padding = 100
  globalThis.ResizeObserver = class {
    constructor(callback) { notify = callback }
    observe() {}
    disconnect() {}
  }
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length }
  globalThis.cancelAnimationFrame = () => {}
  globalThis.getComputedStyle = () => ({ borderTopWidth: '0', borderBottomWidth: '0', paddingTop: '0', paddingBottom: String(padding), marginBottom: '0' })
  const tail = { style: { minHeight: '' }, lastElementChild: { getBoundingClientRect: () => ({ bottom: 100 }) }, getBoundingClientRect: () => ({ top: 0, height: Math.max(100 + padding, parseFloat(tail.style.minHeight) || 0) }) }
  const scroller = { clientHeight: 600, getBoundingClientRect: () => ({ bottom: 600 }), addEventListener() {}, removeEventListener() {} }
  let release
  try {
    release = tailHold.holdStreamTail(scroller, () => tail)
    assert.equal(tail.style.minHeight, '200px')
    padding = 300
    notify()
    frames.shift()()
    assert.equal(tail.style.minHeight, '400px')
    padding = 100
    notify()
    frames.shift()()
    assert.equal(tail.style.minHeight, '200px')
  } finally {
    release?.()
    Object.assign(globalThis, previous)
  }
})

check('正文栏变宽而滚动容器不变（切换会话、侧栏开合）：释放旧高度，不留大空隙', () => {
  const previous = { ResizeObserver: globalThis.ResizeObserver, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame, getComputedStyle: globalThis.getComputedStyle }
  const frames = []
  let notify
  globalThis.ResizeObserver = class {
    constructor(callback) { notify = callback }
    observe() {}
    disconnect() {}
  }
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length }
  globalThis.cancelAnimationFrame = () => {}
  globalThis.getComputedStyle = () => ({ borderTopWidth: '0', borderBottomWidth: '0', paddingTop: '0', paddingBottom: '0', marginBottom: '0' })
  let content = 500
  const tail = { clientWidth: 400, style: { minHeight: '' }, lastElementChild: { getBoundingClientRect: () => ({ bottom: content }) }, getBoundingClientRect: () => ({ top: 0, height: Math.max(content, parseFloat(tail.style.minHeight) || 0) }) }
  const scroller = { clientWidth: 900, clientHeight: 600, getBoundingClientRect: () => ({ bottom: 600 }), addEventListener() {}, removeEventListener() {} }
  let release
  try {
    release = tailHold.holdStreamTail(scroller, () => tail)
    assert.equal(tail.style.minHeight, '500px')
    content = 300
    tail.clientWidth = 700
    notify()
    frames.shift()()
    assert.equal(tail.style.minHeight, '300px')
    content = 260
    notify()
    frames.shift()()
    assert.equal(tail.style.minHeight, '300px', '宽度不变时仍按原规则留住看得见的空白')
  } finally {
    release?.()
    Object.assign(globalThis, previous)
  }
})

check('运行中末行变矮后的空白只短暂保留：停止操作后最多 0.6 秒收回，滚动中顺延，不论空白从何而来', () => {
  const previous = { ResizeObserver: globalThis.ResizeObserver, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame, getComputedStyle: globalThis.getComputedStyle, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  const frames = []
  const timers = []
  let notify
  let clock = 1000
  const listeners = {}
  globalThis.ResizeObserver = class {
    constructor(callback) { notify = callback }
    observe() {}
    disconnect() {}
  }
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length }
  globalThis.cancelAnimationFrame = () => {}
  globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length }
  globalThis.clearTimeout = () => {}
  globalThis.getComputedStyle = () => ({ borderTopWidth: '0', borderBottomWidth: '0', paddingTop: '0', paddingBottom: '0', marginBottom: '0' })
  let content = 500
  const tail = { clientWidth: 400, style: { minHeight: '' }, lastElementChild: { getBoundingClientRect: () => ({ bottom: content }) }, getBoundingClientRect: () => ({ top: 0, height: Math.max(content, parseFloat(tail.style.minHeight) || 0) }) }
  const scroller = { clientWidth: 900, clientHeight: 600, getBoundingClientRect: () => ({ bottom: 600 }), addEventListener(name, fn) { listeners[name] = fn }, removeEventListener() {} }
  const step = (ms) => { clock += ms; notify(); frames.shift()() }
  let release
  try {
    release = tailHold.holdStreamTail(scroller, () => tail, () => clock)
    content = 300
    step(0)
    assert.equal(tail.style.minHeight, '500px', '刚变矮时先留住，避免跳动')
    assert.ok(timers.length > 0, '安排了收回检查')
    step(550)
    assert.equal(tail.style.minHeight, '500px')
    listeners.wheel()
    step(100)
    assert.equal(tail.style.minHeight, '500px', '用户正在滚动：顺延，不在手下改布局')
    step(200)
    assert.equal(tail.style.minHeight, '300px', '停止操作后收回到真实高度')
    step(5000)
    assert.equal(tail.style.minHeight, '300px', '收回后不再被旧高度顶回')
    content = 200
    step(0)
    assert.equal(tail.style.minHeight, '300px')
    step(700)
    assert.equal(tail.style.minHeight, '200px', '再次变矮同样只短暂保留')
  } finally {
    release?.()
    Object.assign(globalThis, previous)
  }
})

check('运行中末行变矮：看得见的空白留住，视口下方的空白收回，最多留半屏', () => {
  assert.equal(tailHold.heldTailHeight(800, 700, 800, 600), 800)
  assert.equal(tailHold.heldTailHeight(800, 700, 760, 600), 760)
  assert.equal(tailHold.heldTailHeight(800, 700, 300, 600), 700)
  assert.equal(tailHold.heldTailHeight(800, 900, 800, 600), 900)
  assert.equal(tailHold.heldTailHeight(1400, 700, 1400, 600), 1000)
})

check('跟随：贴底时保持跟随，无按钮', () => {
  const at = follow.decideFollow(true, { offset: 1000, size: 1500, viewport: 500 }, null, 0)
  assert.deepEqual(at, { stick: true, showJump: false, repin: false })
})

check('跟随：用户上翻后内容变短被夹到底部，不自动恢复跟随', () => {
  const clamped = follow.decideFollow(false, { offset: 1000, size: 1500, viewport: 500 }, 100, 5000)
  assert.deepEqual(clamped, { stick: false, showJump: false, repin: false })
  const never = follow.decideFollow(false, { offset: 1000, size: 1500, viewport: 500 }, null, 5000)
  assert.equal(never.stick, false)
})

check('跟随：用户还没滚到底时，不因40px容差抢回滚动位置', () => {
  const reading = follow.decideFollow(false, { offset: 980, size: 1500, viewport: 500 }, null, 2000)
  assert.deepEqual(reading, { stick: false, showJump: false, repin: false })
  const active = follow.decideFollow(true, { offset: 980, size: 1500, viewport: 500 }, 100, 200)
  assert.deepEqual(active, { stick: false, showJump: false, repin: false })
  const bottom = follow.decideFollow(false, { offset: 1000, size: 1500, viewport: 500 }, 100, 200)
  assert.deepEqual(bottom, { stick: true, showJump: false, repin: false })
})

check('跟随：无用户操作的版面回弹继续跟随并重新贴底', () => {
  const bounce = follow.decideFollow(true, { offset: 600, size: 1500, viewport: 500 }, null, 5000)
  assert.deepEqual(bounce, { stick: true, showJump: false, repin: true })
  const stale = follow.decideFollow(true, { offset: 600, size: 1500, viewport: 500 }, 0, follow.USER_SCROLL_INTENT_MS + 1)
  assert.equal(stale.repin, true)
  const shrink = follow.decideFollow(true, { offset: 600, size: 1200, viewport: 500 }, null, 5000, { offset: 700, size: 1400, viewport: 500 })
  assert.equal(shrink.repin, true, '内容高度变化导致的位移按回弹处理')
  const settled = follow.decideFollow(true, { offset: 900, size: 1500, viewport: 500 }, 4800, 5000, { offset: 1000, size: 1600, viewport: 500 })
  assert.deepEqual(settled, { stick: true, showJump: false, repin: true }, '刚滚到底时尾部变矮引起的位移不当作用户离开底部')
  const leftByUser = follow.decideFollow(true, { offset: 900, size: 1500, viewport: 500 }, 4800, 5000, { offset: 1000, size: 1500, viewport: 500 })
  assert.equal(leftByUser.stick, false, '高度未变时的位移仍按用户滚动处理')
})

check('跟随：没有用户操作时高度不变的上移也重新贴底（拖滚动条与查找跳转经用户意图解除）', () => {
  const moved = follow.decideFollow(true, { offset: 300, size: 1500, viewport: 500 }, null, 5000)
  assert.deepEqual(moved, { stick: true, showJump: false, repin: true })
  const dragged = follow.decideFollow(true, { offset: 300, size: 1500, viewport: 500 }, 4800, 5000)
  assert.deepEqual(dragged, { stick: false, showJump: true, repin: false })
  assert.equal(follow.SCROLL_INTENT_EVENT, 'yan-scroll-intent')
})

check('跟随：用户上滚解除跟随，超过 200px 才显示回到底部', () => {
  const near = follow.decideFollow(true, { offset: 850, size: 1500, viewport: 500 }, 100, 200)
  assert.deepEqual(near, { stick: false, showJump: false, repin: false })
  const far = follow.decideFollow(true, { offset: 700, size: 1500, viewport: 500 }, 100, 200)
  assert.deepEqual(far, { stick: false, showJump: true, repin: false })
  assert.equal(follow.JUMP_THRESHOLD_PX, 200)
})

check('跟随：向下滚轮越过当前底部时明确恢复，不靠接近底部的容差', () => {
  const metrics = { offset: 700, size: 1500, viewport: 500 }
  assert.equal(follow.wheelReachesBottom(metrics, 3000, 0), true)
  assert.equal(follow.wheelReachesBottom(metrics, 100, 0), false)
  assert.equal(follow.wheelReachesBottom(metrics, -3000, 0), false)
  assert.equal(follow.wheelReachesBottom(metrics, 3000, 1), false)
  assert.equal(follow.wheelReachesBottom({ ...metrics, offset: 1000 }, 1, 1), true)
})

check('跟随：翻页键算滚动意图', () => {
  assert.equal(follow.isScrollIntentKey('PageUp'), true)
  assert.equal(follow.isScrollIntentKey('a'), false)
})

check('托底目标：虚拟列表尾行撑超总高时钳在 virtua 已测上限，尾行收缩时按真实底部回落', () => {
  // 复现 Alt+Tab 切回场景：virtua 已测 scrollSize=17853，尾行实际撑开 3027px 导致 DOM scrollHeight=19613
  const overshot = follow.computeBottomTarget({
    scrollTop: 15855,
    scrollHeight: 19613,
    clientHeight: 918,
    virtual: { scrollSize: 17853, viewportSize: 918 },
    tailBottomInView: 3758,
    gap: 0
  })
  assert.equal(overshot, 16935, '不得越过 virtua scrollSize - viewportSize，避免 virtua 判越界卸载全部行')
  assert.ok(overshot < 17853)

  // 回合结束过程区折叠：virtua 尚未收缩（scrollSize=17853），但尾行 DOM 底部已回落到屏内 518
  const collapsed = follow.computeBottomTarget({
    scrollTop: 16935,
    scrollHeight: 17853,
    clientHeight: 918,
    virtual: { scrollSize: 17853, viewportSize: 918 },
    tailBottomInView: 518,
    gap: 0
  })
  assert.equal(collapsed, 16535, '尾行收缩时直接回落到尾行底部，不冲进旧总高的空白区')

  // 负余量与未挂载尾行均安全收敛
  assert.equal(follow.computeBottomTarget({
    scrollTop: 1000,
    scrollHeight: 2000,
    clientHeight: 500,
    virtual: { scrollSize: 1800, viewportSize: 500 },
    tailBottomInView: null,
    gap: -200
  }), 1300)

  // 非虚拟模式直接按 DOM 最大滚动位置
  assert.equal(follow.computeBottomTarget({
    scrollTop: 0,
    scrollHeight: 16067,
    clientHeight: 918,
    virtual: null
  }), 15149)

  // 容器折叠（clientHeight=0）不把 scrollTop 清零
  assert.equal(follow.computeBottomTarget({
    scrollTop: 1234,
    scrollHeight: 0,
    clientHeight: 0,
    virtual: { scrollSize: 0, viewportSize: 0 }
  }), 1234)
})

check('托底策略：后台切回、缩放、减少动效与回合结束超时直接到位，流式期内平滑推进', () => {
  assert.equal(follow.shouldSnapBottom({ instant: false, running: true, endedAt: 0, now: 1000, reducedMotion: false, hidden: false, snapUntil: 0 }), false)
  assert.equal(follow.shouldSnapBottom({ instant: false, running: true, endedAt: 0, now: 1000, reducedMotion: false, hidden: false, snapUntil: 1200 }), true, '切回前台宽限期内直接到位')
  assert.equal(follow.shouldSnapBottom({ instant: false, running: false, endedAt: 0, now: 1000, reducedMotion: false, hidden: false, snapUntil: 0 }), true, '后台结束的回合直接到位')
  assert.equal(follow.shouldSnapBottom({ instant: false, running: false, endedAt: 800, now: 1000, reducedMotion: false, hidden: false, snapUntil: 0 }), false, '刚结束在滑行期内允许滑行')
  assert.equal(follow.shouldSnapBottom({ instant: false, running: false, endedAt: 500, now: 1000, reducedMotion: false, hidden: false, snapUntil: 0 }), true)
  const step = follow.stepFollowGlide(100, 300, 16)
  assert.ok(step.next > 100 && step.next < 300 && !step.done)
  assert.deepEqual(follow.stepFollowGlide(299.6, 300, 16), { next: 300, done: true })
})

check('统一托底控制器：后台隐藏切回、virtua 测量追平与无振荡收敛', () => {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    matchMedia: globalThis.matchMedia,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame
  }
  const listeners = new Map()
  const rafs = new Map()
  let rafSeq = 0
  let hidden = false
  let clock = 1000
  globalThis.document = {
    get visibilityState() { return hidden ? 'hidden' : 'visible' },
    documentElement: { dataset: {} },
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type) { listeners.delete(type) }
  }
  globalThis.window = { addEventListener() {}, removeEventListener() {} }
  globalThis.matchMedia = () => ({ matches: false })
  globalThis.requestAnimationFrame = (fn) => { rafs.set(++rafSeq, fn); return rafSeq }
  globalThis.cancelAnimationFrame = (id) => { rafs.delete(id) }
  try {
    let tailHeight = 187
    let vScrollSize = 16773
    const box = {
      isConnected: true,
      scrollTop: 15855,
      clientWidth: 900,
      clientHeight: 918,
      get scrollHeight() { return Math.max(vScrollSize, 16586 + tailHeight) },
      getBoundingClientRect: () => ({ top: 0, bottom: 918, height: 918 }),
      querySelector: (sel) => sel === '.v3-stream-row--tail'
        ? { getBoundingClientRect: () => ({ top: 16586 - box.scrollTop, bottom: 16586 + tailHeight - box.scrollTop, height: tailHeight }) }
        : null
    }
    const handle = {
      get scrollOffset() { return box.scrollTop },
      get scrollSize() { return vScrollSize },
      viewportSize: 918,
      findItemIndex: () => 0,
      getItemOffset: () => 0,
      scrollToIndex() {}
    }
    let running = true
    let hideNavCalls = 0
    const states = []
    const controller = streamFloor.createStreamFloorController({
      getScroller: () => box,
      getVirtualList: () => handle,
      getItemIds: () => ['u-1', 'a-1'],
      isVirtual: () => true,
      isEmpty: () => false,
      isRunning: () => running,
      isHidden: () => hidden,
      now: () => clock,
      onStateChange: (stick, showJump) => states.push({ stick, showJump }),
      onCancelNavigation: () => {},
      onPageHideNavigation: () => { hideNavCalls += 1 }
    })
    controller.setIdentity('s-virt')
    const detachVis = controller.attachVisibility()
    controller.captureTurnEnd('a-1', true)

    // 切到后台，模型输出超长回复并结束
    hidden = true
    listeners.get('visibilitychange')()
    assert.equal(hideNavCalls, 1, '后台隐藏时立刻收尾正在进行的导航飞行')
    tailHeight = 3027
    running = false
    controller.captureTurnEnd(undefined, false)
    controller.commitTurnEnd()
    assert.equal(box.scrollTop, 15855, '后台隐藏期间不写入 scrollTop')

    // 切回前台，此时 virtua 仍只测到旧高度 17853（尾行实际 3027）
    hidden = false
    clock = 5000
    vScrollSize = 17853
    listeners.get('visibilitychange')()
    assert.equal(box.scrollTop, 16935, '首帧严格钳在 virtua scrollSize - viewportSize，绝不触发卸载循环')
    assert.ok(box.scrollTop < vScrollSize)

    // 下一刻 virtua 测量交付，onResize 通知总高更新到 19613
    vScrollSize = 19613
    clock = 5020
    controller.onVirtualResize()
    assert.equal(box.scrollTop, 18695, '切回宽限期内 virtua 测完后一步到位贴底')

    // 再触发多次 onVirtualResize / onVirtualScroll 保持稳态不跳动
    controller.onVirtualResize()
    assert.equal(box.scrollTop, 18695)
    detachVis()
    controller.dispose()
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
})

function floorFixture(run) {
  const keys = ['document', 'window', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame']
  const prev = Object.fromEntries(keys.map((key) => [key, globalThis[key]]))
  const listeners = new Map()
  const rafs = new Map()
  const fixture = { hidden: false, clock: 1000, size: 5000, tailHidden: false, running: true, writes: 0 }
  let seq = 0
  let top = 4100
  globalThis.document = {
    get visibilityState() { return fixture.hidden ? 'hidden' : 'visible' },
    hasFocus: () => true,
    documentElement: { dataset: {} },
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type) { listeners.delete(type) }
  }
  globalThis.window = { addEventListener() {}, removeEventListener() {} }
  globalThis.matchMedia = () => ({ matches: false })
  globalThis.requestAnimationFrame = (fn) => { rafs.set(++seq, fn); return seq }
  globalThis.cancelAnimationFrame = (id) => { rafs.delete(id) }
  const tail = {
    parentElement: { style: { get visibility() { return fixture.tailHidden ? 'hidden' : '' } } },
    getBoundingClientRect: () => ({ top: fixture.size - 100 - top, bottom: fixture.size - top, height: 100 })
  }
  const box = {
    isConnected: true,
    clientWidth: 900,
    clientHeight: 900,
    get scrollTop() { return top },
    set scrollTop(value) { fixture.writes += 1; top = value },
    get scrollHeight() { return fixture.size },
    getBoundingClientRect: () => ({ top: 0, bottom: 900, height: 900 }),
    querySelector: (selector) => selector === '.v3-stream-row--tail' ? tail : null,
    querySelectorAll: () => []
  }
  const handle = {
    get scrollOffset() { return top },
    get scrollSize() { return fixture.size },
    viewportSize: 900,
    findItemIndex: () => 0,
    getItemOffset: () => 0,
    scrollToIndex() { top = fixture.size - 900 }
  }
  const controller = streamFloor.createStreamFloorController({
    getScroller: () => box,
    getVirtualList: () => handle,
    getItemIds: () => ['u-1', 'a-1'],
    isVirtual: () => true,
    isEmpty: () => false,
    isRunning: () => fixture.running,
    isHidden: () => fixture.hidden,
    now: () => fixture.clock,
    onStateChange: () => {},
    onCancelNavigation: () => {},
    onPageHideNavigation: () => {}
  })
  fixture.controller = controller
  fixture.box = box
  fixture.gap = () => fixture.size - 900 - top
  fixture.show = (visible) => { fixture.hidden = !visible; listeners.get('visibilitychange')() }
  fixture.frames = (count) => {
    for (let i = 0; i < count && !fixture.hidden; i++) {
      fixture.clock += 16
      const batch = [...rafs.values()]
      rafs.clear()
      batch.forEach((fn) => fn(fixture.clock))
    }
  }
  try {
    controller.setIdentity('floor-fixture')
    const detach = controller.attachVisibility()
    run(fixture)
    detach()
    controller.dispose()
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
}

check('托底控制器：恢复途中再次切走不锁死贴底，切回后重新恢复', () => {
  floorFixture((f) => {
    f.show(false)
    f.controller.restoreSession({ identity: 'floor-fixture', virtual: true, switchLoading: false })
    assert.equal(f.controller.settling, false, '隐藏时只记下待恢复，不进入恢复态')
    f.show(true)
    assert.equal(f.controller.settling, true)
    f.show(false)
    assert.equal(f.controller.settling, false, '取消恢复时必须一并解除恢复态')
    f.size += 700
    f.show(true)
    assert.equal(f.controller.settling, true, '没做完的恢复要重新来')
    f.frames(120)
    assert.equal(f.controller.settling, false)
    for (let i = 0; i < 3; i++) {
      f.size += 400
      f.controller.onVirtualResize()
      f.frames(120)
      assert.ok(Math.abs(f.gap()) < 1, `第 ${i + 1} 次增高后仍贴底，实际差 ${f.gap()}`)
    }
  })
})

check('托底控制器：首测缩高不吃掉同帧上翻，只修正尚未补足的部分', () => {
  floorFixture((f) => {
    const floor = f.controller
    floor.markUserIntent()
    f.box.scrollTop = 3800
    f.writes = 0
    floor.onVirtualResize(3800.4)
    assert.equal(f.writes, 0, '已经补偿的亚像素误差不二次写入')
    floor.onVirtualResize(3720)
    assert.equal(f.box.scrollTop, 3720, '保留 scroll 事件之后的 80px 输入')
    f.box.clientWidth -= 100
    floor.onVirtualResize(3640)
    assert.equal(f.box.scrollTop, 3720, '改宽重排不套用首测补偿')
    f.clock += 2000
    floor.onVirtualResize(3640)
    assert.equal(f.box.scrollTop, 3720, '没有滚动意图不写入')
    floor.setStick(true)
    floor.onVirtualResize(3400)
    f.frames(120)
    assert.ok(Math.abs(f.gap()) < 1, '贴底优先')
  })
})

check('托底控制器：新尾行量好高度前不按估算值贴底，量好后立即跟上', () => {
  floorFixture((f) => {
    f.tailHidden = true
    f.size += 240
    f.writes = 0
    f.controller.onTurnsRendered()
    f.frames(5)
    assert.equal(f.writes, 0)
    f.tailHidden = false
    f.size -= 151
    f.controller.onVirtualResize()
    f.frames(120)
    assert.ok(Math.abs(f.gap()) < 1)
  })
})

check('分屏：滚动位置跨视图实例共享，Windows 路径大小写与斜杠一致', () => {
  const snapshot = { top: 420, bottom: false, anchor: { turnId: 'turn-b', offset: 20 } }
  position.saveScrollSnapshot('C:/Sessions/Chat.jsonl', snapshot)
  assert.deepEqual(position.readScrollSnapshot('c:\\sessions\\chat.jsonl'), snapshot)
  position.saveScrollSnapshot('other', { top: 500, bottom: true, anchor: { turnId: 'discard', offset: 0 } })
  assert.equal(position.readScrollSnapshot('other').anchor, null)
  assert.equal(position.readScrollSnapshot('missing'), undefined)
  position.saveScrollSnapshot('', snapshot)
  assert.equal(position.readScrollSnapshot(''), undefined)
})

check('分屏：切焦点后按回合锚点恢复，允许编辑器高度和上方内容变化', () => {
  const box = {
    scrollTop: 200,
    scrollHeight: 2000,
    clientHeight: 500,
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () => [
      { dataset: { turnId: 'a' }, children: [], getBoundingClientRect: () => ({ top: -300, bottom: -10 }) },
      { dataset: { turnId: 'b' }, children: [], getBoundingClientRect: () => ({ top: 80, bottom: 400 }) }
    ]
  }
  assert.deepEqual(position.domMetrics(box), { offset: 200, size: 2000, viewport: 500 })
  assert.deepEqual(position.domAnchor(box), { turnId: 'b', offset: 20, path: [], sub: 20 })
  position.restoreDomScroll(box, { top: 999, bottom: false, anchor: { turnId: 'b', offset: 40 } })
  assert.equal(box.scrollTop, 220, '保持相同回合及回合内偏移，不沿用不同视图的绝对位置')
  position.restoreDomScroll(box, { top: 333, bottom: false, anchor: { turnId: 'gone', offset: 0 } })
  assert.equal(box.scrollTop, 333, '锚点丢失时回退绝对位置')
  position.restoreDomScroll(box, { top: 0, bottom: true, anchor: null })
  assert.equal(box.scrollTop, 2000, '原来贴底的视图继续贴底')
})

check('滚动锚点：记录并按子块路径恢复回合内位置', () => {
  globalThis.HTMLElement = class {}
  const block = (top, bottom, children = []) => Object.assign(new globalThis.HTMLElement(), { children, getBoundingClientRect: () => ({ top, bottom, height: bottom - top }) })
  const inner = block(60, 160)
  const first = block(-200, 40)
  const second = block(40, 260, [inner])
  const turn = Object.assign(block(-200, 260, [first, second]), { dataset: { turnId: 't' } })
  const box = { getBoundingClientRect: () => ({ top: 100 }), querySelectorAll: () => [turn] }
  const anchor = position.domAnchor(box)
  assert.deepEqual(anchor.path, [1, 0])
  assert.equal(anchor.sub, 40)
  assert.equal(position.resolveAnchorPoint(turn, anchor), 100)
  delete globalThis.HTMLElement
})

check('滚动锚点：一次读取兼顾被截断行和完整行，找到后停止扫描', () => {
  let reads = 0
  const nodes = Array.from({ length: 100 }, (_, index) => ({
    dataset: { turnId: `row-${index}` },
    children: [],
    getBoundingClientRect: () => {
      reads++
      return { top: 80 + index * 100, bottom: 180 + index * 100 }
    }
  }))
  const box = { getBoundingClientRect: () => ({ top: 100 }), querySelectorAll: () => nodes }
  assert.deepEqual(position.domReadingAnchors(box), {
    snapshot: { turnId: 'row-0', offset: 20, path: [], sub: 20 },
    resize: { turnId: 'row-1', offset: 80 }
  })
  assert.equal(reads, 3)
  assert.deepEqual(position.domReadingAnchors({ ...box, querySelectorAll: () => [] }), { snapshot: null, resize: null })
  assert.deepEqual(position.domAnchor(box), { turnId: 'row-0', offset: 20, path: [], sub: 20 })
})

check('纯文字收尾也记录正文锚点，不依赖过程区', () => {
  const saved = globalThis.HTMLElement
  class Element { getBoundingClientRect() { return { top: 140 } } closest() { return null } }
  globalThis.HTMLElement = Element
  try {
    const answer = new Element()
    const turn = { querySelector: () => null, querySelectorAll: () => [answer] }
    const box = { querySelectorAll: () => [turn], getBoundingClientRect: () => ({ top: 100 }), clientHeight: 500 }
    assert.deepEqual(position.settleAnchor(box), { node: answer, top: 40 })
    const note = new Element()
    note.closest = () => ({})
    const earlier = new Element()
    turn.querySelectorAll = () => [note, earlier, answer]
    assert.equal(position.settleAnchor(box)?.node, answer)
  } finally { globalThis.HTMLElement = saved }
})

function settleStage() {
  const saved = Object.fromEntries(['HTMLElement', 'document', 'getComputedStyle', 'matchMedia'].map((key) => [key, globalThis[key]]))
  class Element {
    constructor(cls, top, height, children = []) {
      Object.assign(this, { cls, top, height, children: [], parentElement: null, anims: [], isConnected: true })
      this.append(...children)
    }
    append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node) } }
    replace(old, ...nodes) { this.children.splice(this.children.indexOf(old), 1, ...nodes); for (const node of nodes) node.parentElement = this; old.drop() }
    drop() { this.isConnected = false; for (const node of this.children) node.drop() }
    get classList() { return { contains: (name) => this.cls.split(' ').includes(name) } }
    get previousElementSibling() { const list = this.parentElement?.children ?? []; return list[list.indexOf(this) - 1] ?? null }
    get nextElementSibling() { const list = this.parentElement?.children ?? []; return list[list.indexOf(this) + 1] ?? null }
    getBoundingClientRect() { return { top: this.top, bottom: this.top + this.height, height: this.height } }
    contains(node) { for (let n = node; n; n = n.parentElement) if (n === this) return true; return false }
    all() { return this.children.flatMap((node) => [node, ...node.all()]) }
    matches(selector) { return selector.startsWith('[data-testid=') ? this.cls.split(' ').includes(selector.slice(14, -2)) : selector.slice(1).replace('[data-turn-id]', '').split('.').every((name) => this.cls.split(' ').includes(name)) }
    closest(selector) { for (let n = this; n; n = n.parentElement) if (n.matches(selector)) return n; return null }
    querySelector(selector) { return this.all().find((node) => node.matches(selector)) ?? null }
    querySelectorAll(selector) { return this.all().filter((node) => node.matches(selector)) }
    animate(frames, options) { this.anims.push({ frames, options }) }
    get slide() { const y = this.anims.find((a) => a.frames[0].transform)?.frames[0].transform; return y ? Number(/-?[\d.]+/.exec(y)[0]) : 0 }
    get fades() { return this.anims.some((a) => a.frames[0].opacity === 0) }
  }
  globalThis.HTMLElement = Element
  globalThis.document = { documentElement: { dataset: {} } }
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '300ms' })
  globalThis.matchMedia = () => ({ matches: false })
  const el = (cls, top, height, ...children) => new Element(cls, top, height, children)
  const stage = (...rows) => Object.assign(el('v3-stream', 0, 800, ...rows), { clientHeight: 800 })
  const capture = (box) => { const anchor = position.settleAnchor(box); return anchor && { ...anchor, above: position.captureAbove(box, anchor) } }
  return { el, stage, capture, restore: () => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete globalThis[key]; else globalThis[key] = value } }
}

check('回合结束归位：答复没显示过时锚点落到整个回合，原有内容平移、新内容就地淡入', () => {
  const { el, stage, capture, restore } = settleStage()
  try {
    const user = el('v3-msg user', 20, 60)
    const spread = el('v3-spread', 100, 600, el('v3-process-notes', 100, 40, el('v3-para', 100, 40)), el('v3-process', 150, 550))
    const shell = el('v3-result-shell', 0, 0)
    const body = el('v3-assistant-body', 100, 600, spread, shell)
    const turn = el('v3-msg assistant', 100, 600, body)
    const box = stage(user, turn)
    const anchor = capture(box)
    assert.equal(anchor.node, spread, '过程叙述与没有尺寸的结果区都不能当锚点')
    body.replace(spread, el('v3-fold', 500, 30), el('v3-seg', 550, 60, el('v3-para', 550, 60)))
    Object.assign(turn, { top: 500, height: 200 })
    user.top = 420
    const live = position.connectedAnchor(anchor)
    assert.equal(live.node, turn)
    position.glideTurnEnd(box, live)
    assert.deepEqual([user.slide, user.fades], [-400, false], '原本在屏上的用户气泡滑完全程，不闪')
    assert.deepEqual([turn.slide, turn.fades], [-16, true])
    assert.ok([user, turn].every((node) => node.anims.every((a) => a.options.duration === 300)), '时长不随位移变长')
  } finally { restore() }
})

check('回合结束归位：过程区没有折叠时跟着过程区平移，不淡入', () => {
  const { el, stage, capture, restore } = settleStage()
  try {
    const user = el('v3-msg user', 20, 60)
    const spread = el('v3-spread', 100, 600)
    const notice = el('v3-live-notice', 710, 24)
    const body = el('v3-assistant-body', 100, 634, spread, notice)
    const box = stage(user, el('v3-msg assistant', 100, 634, body))
    const anchor = capture(box)
    assert.equal(anchor.node, notice)
    const reply = el('v3-seg', 460, 300, el('v3-para', 460, 300))
    body.replace(notice, reply)
    spread.top = -150
    user.top = -230
    const live = position.connectedAnchor(anchor)
    assert.equal(live.node, spread)
    position.glideTurnEnd(box, live)
    assert.deepEqual([user, spread, reply].map((node) => [node.slide, node.fades, node.anims.length]), [[250, false, 1], [250, false, 1], [250, false, 1]])
  } finally { restore() }
})

check('回合结束归位：有答复锚点时短位移平移，视口外进来的内容跟着答复淡入', () => {
  const { el, stage, capture, restore } = settleStage()
  const run = (processHeight) => {
    const user = el('v3-msg user', 600 - processHeight - 80, 60)
    const spread = el('v3-spread', 600 - processHeight, processHeight)
    const para = el('v3-para', 620, 60)
    const body = el('v3-assistant-body', 0, 0, spread, el('v3-seg', 620, 60, para))
    const box = stage(user, el('v3-msg assistant', 600 - processHeight, processHeight + 80, body))
    const anchor = capture(box)
    assert.equal(anchor.node, para)
    const fold = el('v3-fold', 510, 30)
    body.replace(spread, fold)
    para.top = 560
    user.top = 430
    position.glideTurnEnd(box, position.connectedAnchor(anchor))
    return [para, fold, user].map((node) => [node.slide, node.fades])
  }
  try {
    assert.deepEqual(run(240), [[60, false], [-150, false], [-150, false]], '位移不大：全部平移')
    assert.deepEqual(run(400), [[60, false], [44, true], [-310, false]], '用户气泡原本在屏上：平移；折叠行是新的：淡入')
    assert.deepEqual(run(1300), [[60, false], [44, true], [44, true]], '都在视口外：与答复同向滑最后一段并淡入')
  } finally { restore() }
})

check('分屏：共享滚动记录有界，不无限保留历史会话', () => {
  for (let i = 0; i < 33; i += 1) position.saveScrollSnapshot(`bounded-${i}`, { top: i, bottom: false, anchor: null })
  assert.equal(position.readScrollSnapshot('bounded-0'), undefined)
  assert.equal(position.readScrollSnapshot('bounded-32').top, 32)
})

check('Markdown 缓存键：HTML 开关不靠拼接正文区分', () => {
  const preview = mdKey.markdownCacheKey({ lang: 'zh-CN', allowHtml: true, math: false, text: '<b>x</b>' })
  const chat = mdKey.markdownCacheKey({ lang: 'zh-CN', allowHtml: false, math: false, text: 'html:<b>x</b>' })
  assert.notEqual(preview, chat)
  assert.notEqual(mdKey.markdownCacheKey({ lang: 'zh-CN', allowHtml: false, math: true, text: 'a' }), mdKey.markdownCacheKey({ lang: 'zh-CN', allowHtml: false, math: false, text: 'math:a' }))
  assert.notEqual(mdKey.markdownCacheKey({ lang: 'zh-CN', allowHtml: false, math: false, text: 'a|b' }), mdKey.markdownCacheKey({ lang: 'zh-CN|a', allowHtml: false, math: false, text: 'b' }))
})

check('提问回执：运行中、已答、跳过、失败', () => {
  assert.equal(receipt.questionReceipt({ name: 'question', status: 'running', args: { question: 'Q?' } }).state, 'pending')
  const answered = receipt.questionReceipt({ name: 'question', status: 'ok', args: { question: 'Q?' }, output: 'Answer: 蓝色' })
  assert.deepEqual(answered, { state: 'answered', question: 'Q?', answer: '蓝色', pairs: [] })
  assert.equal(receipt.questionReceipt({ name: 'question', status: 'ok', details: { question: 'Q?', cancelled: true } }).state, 'skipped')
  assert.equal(receipt.questionReceipt({ name: 'question', status: 'error', args: { question: 'Q?' } }).state, 'failed')
  assert.equal(receipt.isQuestionCall({ name: 'question' }), true)
  assert.equal(receipt.isQuestionCall({ name: 'bash' }), false)
})

check('提问回执：表单字段按标签成对展示', () => {
  const model = receipt.questionReceipt({
    name: 'question',
    status: 'ok',
    details: { question: '配置', fields: [{ name: 'a', label: '名称' }, { name: 'b' }, { name: 'c' }], answers: { a: '砚', b: ['x', 'y'] }, answer: '{}' }
  })
  assert.equal(model.state, 'answered')
  assert.equal(model.answer, null)
  assert.deepEqual(model.pairs, [{ label: '名称', value: '砚' }, { label: 'b', value: 'x、y' }])
})

check('高亮：超限回退纯文本', () => {
  assert.equal(highlight.exceedsHighlightLimits('const a = 1\n'), false)
  assert.equal(highlight.exceedsHighlightLimits('x'.repeat(highlight.HIGHLIGHT_MAX_CHARS + 1)), true)
  assert.equal(highlight.exceedsHighlightLimits('a\n'.repeat(highlight.HIGHLIGHT_MAX_LINES + 1)), true)
  assert.equal(highlight.exceedsHighlightLimits('y'.repeat(highlight.HIGHLIGHT_MAX_LINE_CHARS + 1)), true)
  assert.equal(highlight.highlightTree('a\n'.repeat(highlight.HIGHLIGHT_MAX_LINES + 1), 'ts'), null)
})

check('高亮：别名可用，未知语言不高亮', () => {
  assert.equal(highlight.highlightLanguage('TS'), 'ts')
  assert.equal(highlight.highlightLanguage('pwsh'), 'pwsh')
  assert.equal(highlight.highlightLanguage('nope-lang'), null)
  const tree = highlight.highlightTree('const a = 1', 'ts')
  assert.ok(tree && tree.type === 'root')
  assert.ok(JSON.stringify(tree).includes('hljs-keyword'))
})

check('高亮：超大代码块打上 no-highlight 标记', () => {
  const big = 'x'.repeat(highlight.HIGHLIGHT_MAX_CHARS + 1)
  const code = { type: 'element', tagName: 'code', properties: { className: ['language-ts'] }, children: [{ type: 'text', value: big }] }
  const small = { type: 'element', tagName: 'code', properties: {}, children: [{ type: 'text', value: 'ok' }] }
  const tree = { type: 'root', children: [{ type: 'element', tagName: 'pre', properties: {}, children: [code] }, { type: 'element', tagName: 'pre', properties: {}, children: [small] }] }
  highlight.rehypeMarkOversizedCode()(tree)
  assert.deepEqual(code.properties.className, ['language-ts', 'no-highlight'])
  assert.equal(code.properties.dataHighlight, 'plain')
  assert.equal(small.properties.dataHighlight, undefined)
})

check('公式：只在像 TeX 的内容上按需加载', () => {
  assert.equal(math.needsMath('价格 $5 和 $10'), false)
  assert.equal(math.needsMath('$$\\int_0^1 x\\,dx$$'), true)
  assert.equal(math.needsMath('设 $x^2 + y^2 = 1$。'), true)
  assert.equal(math.needsMath('变量 $PATH 与 $HOME'), false)
  assert.equal(math.needsMath('没有美元符号'), false)
  assert.equal(math.mathLoadState(), 'idle')
})

check('公式：独占一段的 $$…$$ 按块级公式渲染', () => {
  const source = '$$x^2$$\n\n行内 $$y$$ 不变'
  const code = (start) => ({ type: 'element', tagName: 'code', properties: { className: ['language-math', 'math-inline'] }, position: { start: { offset: start } }, children: [{ type: 'text', value: 'x' }] })
  const alone = code(0)
  const mixed = code(source.indexOf('$$y'))
  const tree = { type: 'root', children: [
    { type: 'element', tagName: 'p', properties: {}, children: [alone] },
    { type: 'element', tagName: 'p', properties: {}, children: [{ type: 'text', value: '行内 ' }, mixed, { type: 'text', value: ' 不变' }] }
  ] }
  math.rehypeDisplayDoubleDollar()(tree, { value: source })
  assert.deepEqual(alone.properties.className, ['language-math', 'math-display'])
  assert.deepEqual(mixed.properties.className, ['language-math', 'math-inline'])
  const single = code(0)
  math.rehypeDisplayDoubleDollar()({ type: 'root', children: [{ type: 'element', tagName: 'p', properties: {}, children: [single] }] }, { value: '$x$' })
  assert.deepEqual(single.properties.className, ['language-math', 'math-inline'])
})

check('翻页键：只认不带修饰键的 PageUp / PageDown，步长扣掉被输入框盖住的高度', () => {
  const key = (name, extra = {}) => ({ key: name, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra })
  assert.equal(follow.pageKeyDirection(key('PageUp')), -1)
  assert.equal(follow.pageKeyDirection(key('PageDown')), 1)
  assert.equal(follow.pageKeyDirection(key('Home')), 0)
  assert.equal(follow.pageKeyDirection(key('PageDown', { ctrlKey: true })), 0, 'Ctrl+PageDown 留给右栏切标签')
  assert.equal(follow.pageKeyDirection(key('PageUp', { shiftKey: true })), 0)
  assert.equal(follow.pageKeyDirection(key('PageUp', { isComposing: true })), 0)
  assert.equal(follow.pageStep(900, 100), 700)
  assert.equal(follow.pageStep(900, 5000), 263, '输入框再高也至少翻三分之一屏')
})

check('翻页：连按累加，行高修正不影响翻过的距离，到顶停住，翻到底恢复跟随', () => {
  floorFixture((f) => {
    f.controller.restoreSession({ identity: 'floor-fixture', virtual: true, switchLoading: false })
    f.frames(80)
    assert.equal(f.controller.settling, false)
    const bottom = f.box.scrollTop
    assert.equal(f.controller.pageBy(-1, 100), true)
    assert.equal(f.controller.stick, false, '往上翻立刻停止跟随')
    f.frames(2)
    f.box.scrollTop += 300
    f.controller.pageBy(-1, 100)
    f.frames(80)
    assert.ok(Math.abs(bottom + 300 - f.box.scrollTop - 1400) <= 2, `连按两次共翻两页，实际 ${bottom + 300 - f.box.scrollTop}`)
    for (let i = 0; i < 60; i++) { f.controller.pageBy(-1, 100); f.frames(40) }
    assert.equal(f.box.scrollTop, 0)
    assert.equal(f.controller.pageBy(-1, 100), false, '已经到顶不再动')
    for (let i = 0; i < 60; i++) { f.controller.pageBy(1, 100); f.frames(40); f.controller.onVirtualScroll(); f.frames(2) }
    assert.equal(f.controller.stick, true, '翻到底恢复跟随')
  })
})

process.stdout.write(`\n${pass} 项通过\n`)

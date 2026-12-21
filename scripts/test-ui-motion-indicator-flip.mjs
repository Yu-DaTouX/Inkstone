import { runSuite } from './lib/test-suite.mjs'

// 最小假 DOM：只提供 indicator-flip 读到的根节点状态、计算样式、元素几何与 WAAPI
function fakeDom() {
  const attrs = new Set()
  const root = { dataset: {}, hasAttribute: (name) => attrs.has(name) }
  let reduceQuery = false
  globalThis.document = { documentElement: root }
  globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => (name === '--dur-2' ? '160ms' : '') })
  globalThis.matchMedia = (query) => ({ matches: query.includes('reduce') && reduceQuery })
  const animations = []
  const parent = { offsetWidth: 400, scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 40 }) }
  globalThis.HTMLElement = class {}
  Object.setPrototypeOf(parent, globalThis.HTMLElement.prototype)
  const el = {
    box: { left: 0, top: 0, width: 80, height: 28 },
    offsetParent: parent,
    parentElement: parent,
    getBoundingClientRect() {
      return { ...this.box, right: this.box.left + this.box.width, bottom: this.box.top + this.box.height }
    },
    animate(keyframes, options) {
      const listeners = []
      const animation = {
        keyframes,
        options,
        playState: 'running',
        progress: 0,
        cancelled: false,
        effect: { getComputedTiming: () => ({ progress: animation.progress }) },
        cancel() {
          animation.cancelled = true
          animation.playState = 'idle'
        },
        addEventListener: (type, fn) => listeners.push(fn)
      }
      animations.push(animation)
      return animation
    }
  }
  return { root, attrs, el, animations, setReduceQuery: (value) => { reduceQuery = value } }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const { createIndicatorFlip } = await compile('src/renderer/src/ui-coss/indicator-flip.ts')

  {
    const dom = fakeDom()
    const flip = createIndicatorFlip()
    flip.place(dom.el)
    dom.el.box = { left: 120, top: 0, width: 80, height: 28 }
    flip.update(dom.el)
    ok(dom.animations.length === 1 && dom.animations[0].options.duration === 160 && dom.animations[0].options.easing === 'linear', '换位置时补一段 160ms linear 的 transform')
    ok(dom.animations[0].keyframes[0].transform.startsWith('translate(-120px, 0px)'), '从上一帧的位置滑过来')

    dom.animations[0].progress = 0.5
    dom.root.dataset.reduceMotion = 'true'
    dom.el.box = { left: 240, top: 0, width: 80, height: 28 }
    flip.update(dom.el)
    ok(dom.animations[0].cancelled, '运行中切到减少动效：下一次更新先取消仍在跑的位移')
    ok(dom.animations.length === 1, '减少动效后不再起新的位移，指示条直接停在新位置')
    delete dom.root.dataset.reduceMotion
  }

  {
    const dom = fakeDom()
    const flip = createIndicatorFlip()
    flip.place(dom.el)
    dom.el.box = { left: 120, top: 0, width: 80, height: 28 }
    flip.update(dom.el)
    dom.setReduceQuery(true)
    dom.el.box = { left: 0, top: 0, width: 80, height: 28 }
    flip.update(dom.el)
    ok(dom.animations[0].cancelled && dom.animations.length === 1, '系统减少动效在运行中打开时同样取消并直接到位')
  }

  {
    const dom = fakeDom()
    const flip = createIndicatorFlip()
    flip.place(dom.el)
    dom.attrs.add('data-motion-hold')
    dom.el.box = { left: 120, top: 0, width: 80, height: 28 }
    flip.update(dom.el)
    ok(dom.animations.length === 0, '动效暂停（data-motion-hold）期间不补位移')
  }

  {
    const dom = fakeDom()
    const flip = createIndicatorFlip()
    flip.place(dom.el)
    dom.el.box = { left: 100, top: 0, width: 80, height: 28 }
    flip.update(dom.el)
    dom.animations[0].progress = 0.25
    dom.el.box = { left: 0, top: 0, width: 80, height: 28 }
    flip.update(dom.el)
    ok(dom.animations[0].cancelled && dom.animations[1].keyframes[0].transform.startsWith('translate(25px, 0px)'), '中途反向从当前进度的位置接上，不回到起点')
  }
})

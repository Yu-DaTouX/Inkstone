import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 手机返回键 = history.back()：抽屉 / 右栏盖在会话上时先压一条历史记录，返回键只关层，不退出 App；
// 手动关掉层要把压的那条退回去，否则下一次返回键什么都不发生

// 带异步落地的假 window：back() 排进队列，由 flush() 触发 popstate，和浏览器一样
function fakeWindow() {
  const stack = [{ state: null }]
  let index = 0
  const listeners = new Set()
  const queue = []
  const host = {
    history: {
      get state() { return stack[index].state },
      pushState(state) { stack.splice(index + 1); stack.push({ state }); index = stack.length - 1 },
      back() { queue.push(() => { if (index > 0) { index -= 1; fire() } }) }
    },
    addEventListener(_type, listener, options) {
      listeners.add(options?.once ? Object.assign(() => { listeners.delete(listener); listener() }, { key: listener }) : listener)
    },
    removeEventListener(_type, listener) { listeners.delete(listener) }
  }
  const fire = () => { for (const l of [...listeners]) l() }
  return {
    host,
    depth: () => index,
    // 用户按返回键
    press() { host.history.back(); this.flush() },
    flush() { while (queue.length) queue.shift()() }
  }
}

await runSuite(import.meta.url, async (ok) => {
  const { holdOverlayBack } = await importTestBundle({
    stdin: { contents: `export { holdOverlayBack } from './src/web-remote/src/api/overlay-back'`, resolveDir: process.cwd(), loader: 'ts' }
  })

  {
    const win = fakeWindow()
    let closed = 0
    const release = holdOverlayBack(win.host, () => { closed++; return false })
    ok(win.depth() === 1, '层打开时压了一条历史记录')
    win.press()
    ok(closed === 1 && win.depth() === 0, '返回键只关层，历史回到原位（再按一次才会退出 App）')
    release()
    win.flush()
    ok(win.depth() === 0, '返回键关掉后释放不会再多退一步')
  }

  {
    const win = fakeWindow()
    const release = holdOverlayBack(win.host, () => false)
    release()
    ok(win.depth() === 1, '点按钮手动关层：退回的 back() 还没落地')
    win.flush()
    ok(win.depth() === 0, '落地后压的那条被退回，返回键不会白按一次')
  }

  {
    const win = fakeWindow()
    let closed = 0
    let open = 2
    const release = holdOverlayBack(win.host, () => { closed++; open--; return open > 0 })
    win.press()
    ok(closed === 1 && win.depth() === 1, '两层都开着：第一次返回键关上面一层，下面一层继续占着一条历史')
    win.press()
    ok(closed === 2 && win.depth() === 0, '第二次返回键关下面一层')
    release()
    win.flush()
    ok(win.depth() === 0, '层都关完后释放不再动历史')
  }

  {
    const win = fakeWindow()
    let closed = 0
    const first = holdOverlayBack(win.host, () => { closed++; return false })
    first()
    const second = holdOverlayBack(win.host, () => { closed++; return false })
    win.flush()
    await Promise.resolve()
    ok(closed === 0, '手动关层后立刻再开：上一次退回的 back() 不会误关新层')
    ok(win.depth() === 1, '新层压的历史记录保留')
    win.press()
    ok(closed === 1 && win.depth() === 0, '新层照常被返回键关掉')
    second()
  }

  {
    // 抽屉里长按弹出会话菜单：两处各压一条，返回键和手动关都只动最上面那处
    const win = fakeWindow()
    let drawer = 0
    let menu = 0
    const releaseDrawer = holdOverlayBack(win.host, () => { drawer++; return false })
    const releaseMenu = holdOverlayBack(win.host, () => { menu++; return false })
    win.press()
    ok(menu === 1 && drawer === 0, '菜单盖在抽屉上：返回键只关菜单')
    releaseMenu()
    win.press()
    ok(drawer === 1 && win.depth() === 0, '再按一次才关抽屉')
    releaseDrawer()
    win.flush()
  }

  {
    const win = fakeWindow()
    let drawer = 0
    const releaseDrawer = holdOverlayBack(win.host, () => { drawer++; return false })
    const releaseMenu = holdOverlayBack(win.host, () => false)
    releaseMenu()
    win.flush()
    ok(drawer === 0 && win.depth() === 1, '点按钮关菜单：退回历史的那一下不会把抽屉一起关掉')
    win.press()
    ok(drawer === 1 && win.depth() === 0, '抽屉照常响应下一次返回键')
    releaseDrawer()
  }
})

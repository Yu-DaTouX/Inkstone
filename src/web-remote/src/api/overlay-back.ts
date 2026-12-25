// 手机的返回键（安卓 App、手机浏览器）等于 history.back()。抽屉和右栏盖在会话上时先压一条历史记录，
// 返回键只是把它弹掉，由 popstate 去关最上面那层；没有盖着的层就不压栈，返回键照旧退出 App / 回上一页。
export interface BackHost {
  history: { pushState(state: unknown, title: string): void; back(): void; readonly state: unknown }
  addEventListener(type: 'popstate', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'popstate', listener: () => void): void
}

const MARK = 'yanOverlayBack'
const isMarked = (state: unknown): boolean => typeof state === 'object' && state !== null && MARK in state

// 手动关掉层之后要把压的那条退回去，history.back() 是异步落地的；落地前再压新的一条会被它误弹掉
let settling: Promise<void> | null = null

// 菜单开在抽屉、右栏上面时有两处同时占着历史：只有最后压栈的那处响应返回键
const holders: symbol[] = []

// onBack：关掉最上面一层，返回「下面是否还有层开着」，有的话再压一条，下次返回键接着关
export function holdOverlayBack(host: BackHost, onBack: () => boolean): () => void {
  const id = Symbol('overlay')
  let held = false
  let released = false

  const drop = (): void => {
    const at = holders.indexOf(id)
    if (at >= 0) holders.splice(at, 1)
  }
  const onPop = (): void => {
    // settling 期间的 popstate 是手动关层退回来的那一下，不是用户按返回键
    if (!held || settling || holders.at(-1) !== id) return
    held = false
    // 监听按压栈先后触发，下面那处已经先跑过并忽略了这一次，这里可以直接让位
    drop()
    if (onBack()) push()
  }
  const push = (): void => {
    host.history.pushState({ [MARK]: true }, '')
    held = true
    if (!holders.includes(id)) holders.push(id)
  }
  const start = (): void => {
    if (released) return
    host.addEventListener('popstate', onPop)
    push()
  }

  if (settling) void settling.then(start)
  else start()

  return () => {
    released = true
    host.removeEventListener('popstate', onPop)
    drop()
    if (!held || !isMarked(host.history.state)) return
    held = false
    const wait = new Promise<void>((resolve) => {
      host.addEventListener('popstate', () => {
        if (settling === wait) settling = null
        resolve()
      }, { once: true })
    })
    settling = wait
    host.history.back()
  }
}

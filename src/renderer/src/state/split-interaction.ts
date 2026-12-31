/** 分屏里没有焦点的一格被点中时，点击处理函数执行期间记着「怎么把焦点移过去」 */
let pending: (() => void) | null = null

export function noteTileInteraction(focus: () => void): void {
  pending = focus
  const clear = (): void => {
    if (pending === focus) pending = null
  }
  // 到 window 时这次点击的处理函数都跑完了；中途被拦下的靠定时器兜底
  window.addEventListener('click', clear, { once: true })
  window.setTimeout(clear, 0)
}

/** 点消息里的文件、链接、子代理要打开右栏时先调一次：在哪一格点的，就在哪一格打开 */
export function focusInteractedTile(): void {
  const focus = pending
  pending = null
  focus?.()
}

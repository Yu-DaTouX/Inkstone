// 左栏、会话栏、右栏开合期间根上挂着这些标记，消息列宽度或让位每帧都在变。
// 只为最终宽度服务的测量和重渲染在这期间每帧做一遍既拖慢帧又没人看得出，等开合结束再做一次。
export const PANEL_SLIDE_FLAGS = ['data-sidebar-sliding', 'data-bar-sliding', 'data-rp-sliding']

export function panelSliding(): boolean {
  const root = document.documentElement
  return PANEL_SLIDE_FLAGS.some((flag) => root.hasAttribute(flag))
}

// 开合结束（标记都撤掉）时调一次；返回取消函数
export function afterPanelSlide(callback: () => void): () => void {
  const observer = new MutationObserver(() => {
    if (panelSliding()) return
    observer.disconnect()
    callback()
  })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: PANEL_SLIDE_FLAGS })
  return () => observer.disconnect()
}

// 右栏外层宽度过渡期间挂 data-rp-sliding。要在开合那一帧之前就挂上（消息列第一帧变宽时就不能再补平移），
// 所以由开合方同步调用；过渡跑完、被打断后没有新的接上，或者根本没起过渡（减弱动效、宽度没变）时撤掉。返回撤掉函数
export function markRightPanelSliding(el: HTMLElement): () => void {
  const root = document.documentElement
  root.setAttribute('data-rp-sliding', '')
  let frame = 0
  const running = (): boolean => el.getAnimations().some((animation) => animation instanceof CSSTransition && animation.transitionProperty === 'width' && animation.playState === 'running')
  const finish = (): void => {
    cancelAnimationFrame(frame)
    el.removeEventListener('transitionend', ended)
    el.removeEventListener('transitioncancel', ended)
    root.removeAttribute('data-rp-sliding')
  }
  const settle = (): void => {
    if (!running()) finish()
  }
  function ended(event: TransitionEvent): void {
    if (event.target === el && event.propertyName === 'width') settle()
  }
  el.addEventListener('transitionend', ended)
  el.addEventListener('transitioncancel', ended)
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(settle)
  })
  return finish
}

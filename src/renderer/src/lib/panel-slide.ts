// 左栏、会话栏开合期间根上挂着这两个标记，消息列宽度或让位每帧都在变。
// 只为最终宽度服务的测量和重渲染在这期间每帧做一遍既拖慢帧又没人看得出，等开合结束再做一次。
const FLAGS = ['data-sidebar-sliding', 'data-bar-sliding']

export function panelSliding(): boolean {
  const root = document.documentElement
  return FLAGS.some((flag) => root.hasAttribute(flag))
}

// 开合结束（两个标记都撤掉）时调一次；返回取消函数
export function afterPanelSlide(callback: () => void): () => void {
  const observer = new MutationObserver(() => {
    if (panelSliding()) return
    observer.disconnect()
    callback()
  })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: FLAGS })
  return () => observer.disconnect()
}

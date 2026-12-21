// 会话栏开合期间根上挂着这个标记，消息列让位每帧都在变（左栏、右栏开合占位一次到位，不再逐帧变宽）。
// 只为最终宽度服务的测量和重渲染在这期间每帧做一遍既拖慢帧又没人看得出，等开合结束再做一次。
export const PANEL_SLIDE_FLAGS = ['data-bar-sliding']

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

// 面板淡出的卸载/让位计时在提交后就开始，过渡要到下一帧样式计算才起步；多留两帧，免得淡到一半就撤掉
export const PANEL_EXIT_SLACK_MS = 34

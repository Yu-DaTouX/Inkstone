// 侧栏、会话栏逐帧开合时，消息列每帧都在变宽变窄，整段长消息跟着逐帧换行会把帧拖慢。
// 开合开始时把离视口较远的段落按当前高度冻结、跳过重排，只排看得见的；结束后解冻，按最终宽度排一次。
// 冻结高度取开合前的真实高度，切换那一帧滚动高度不变，贴底和阅读位置都不会跳。
// 只处理最后三轮：更早的轮次本身已在视口外跳过渲染，再去量它们的段落反而会逼出整段排版。
const BLOCKS = '.v3-stream-inner > .v3-msg:nth-last-child(-n + 3) .v3-prose > *'
// 开合期间正文变宽会让可见段落变矮，贴底时上方段落会被带进视口，所以多留一段余量
const MARGIN = 1.5

export function freezeOffscreenProse(stream: HTMLElement): () => void {
  const view = stream.getBoundingClientRect()
  const pad = view.height * MARGIN
  const frozen: HTMLElement[] = []
  for (const block of stream.querySelectorAll<HTMLElement>(BLOCKS)) {
    const rect = block.getBoundingClientRect()
    if (rect.height <= 0 || (rect.bottom > view.top - pad && rect.top < view.bottom + pad)) continue
    frozen.push(block)
    block.style.setProperty('--freeze-h', `${rect.height}px`)
  }
  for (const block of frozen) block.dataset.freeze = ''
  return () => {
    for (const block of frozen) {
      delete block.dataset.freeze
      block.style.removeProperty('--freeze-h')
    }
  }
}

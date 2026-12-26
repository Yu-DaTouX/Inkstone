import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import type { ReplyPair } from '@shared/prompt-suggestion'
import type { SuggestionInk } from '@shared/suggestion-ink'

function locate(block: Element, quote: string): Range | null {
  const text = block.textContent ?? ''
  const visible = text.includes(quote) ? quote : quote.replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
  const start = text.indexOf(visible)
  // 正文里出现两次就分不清问的是哪一句，宁可不划
  if (!visible || start < 0 || start !== text.lastIndexOf(visible)) return null
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let offset = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const end = offset + (node.textContent?.length ?? 0)
    if (offset <= start && start < end) range.setStart(node, start - offset)
    if (end >= start + visible.length) {
      range.setEnd(node, start + visible.length - offset)
      return range
    }
    offset = end
  }
  return null
}

interface Stroke { x: number; y: number; width: number; height: number }

/** 荧光笔：垫在正文下面、画在消息里面，跟着内容一起滚动 */
export function ReplyInk({ quote, ink }: { quote: string; ink: SuggestionInk }): ReactElement {
  const ref = useRef<SVGSVGElement>(null)
  const [strokes, setStrokes] = useState<Stroke[]>([])
  useLayoutEffect(() => {
    const block = ref.current?.parentElement
    if (!block) return
    const draw = (): void => {
      const origin = block.getBoundingClientRect()
      const lines: Stroke[] = []
      for (const rect of locate(block, quote)?.getClientRects() ?? []) {
        if (!rect.width) continue
        const x = rect.left - origin.left
        const y = rect.top - origin.top
        const last = lines.at(-1)
        // 行内代码比正文矮一点，同一行只画一笔
        if (last && Math.abs(last.y + last.height / 2 - y - rect.height / 2) < rect.height / 2) {
          const bottom = Math.max(last.y + last.height, y + rect.height)
          last.width = Math.max(last.width, x + rect.width - last.x)
          last.y = Math.min(last.y, y)
          last.height = bottom - last.y
        } else lines.push({ x, y, width: rect.width, height: rect.height })
      }
      setStrokes(old => JSON.stringify(old) === JSON.stringify(lines) ? old : lines)
    }
    const resize = new ResizeObserver(draw)
    resize.observe(block)
    void document.fonts?.ready.then(draw)
    draw()
    return () => resize.disconnect()
  }, [quote])
  return (
    <svg ref={ref} className="rw-ink" aria-hidden="true" data-suggestion-ink={ink} data-testid="remote-reply-ink">
      {strokes.map(({ x, y, width, height }, i) => (
        <path key={i} transform={`translate(${x - 3} ${y}) scale(${(width + 6) / 100} ${height / 20})`} d={`M1 2 Q42 ${i % 2 ? 4 : 0} 100 1 L99 18 Q51 20 0 19 Z`} />
      ))}
    </svg>
  )
}

/** 二选一回复：点一下发出去，长按先填进输入框改 */
export function SuggestedReplies({ pair, ink, disabled, onSend, onEdit }: {
  pair: ReplyPair
  ink: SuggestionInk
  disabled: boolean
  onSend: (text: string) => void
  onEdit: (text: string) => void
}): ReactElement {
  const press = useRef<{ timer?: ReturnType<typeof setTimeout>; held: boolean }>({ held: false })
  const cancel = (): void => clearTimeout(press.current.timer)
  return (
    <div className="rw-replies" role="group" aria-label="建议回复" data-suggestion-ink={ink} data-testid="remote-suggested-replies">
      {pair.choices.map((text, index) => (
        <button key={text} type="button" disabled={disabled} data-target={pair.target === index || undefined}
          onPointerDown={() => {
            cancel()
            press.current = { held: false, timer: setTimeout(() => {
              press.current.held = true
              navigator.vibrate?.(10)
              onEdit(text)
            }, 450) }
          }}
          onPointerUp={cancel} onPointerCancel={cancel} onPointerLeave={cancel} onContextMenu={event => event.preventDefault()}
          onClick={event => {
            if (!press.current.held && event.detail <= 1) onSend(text)
            press.current.held = false
          }}>
          <span>{text}</span>
        </button>
      ))}
    </div>
  )
}

import { useLayoutEffect, useRef, useState, type CSSProperties, type JSX } from 'react'
import { inkSweep } from '../../../../shared/suggestion-ink'
import { useStore } from '../../state/store'
import '../suggestion-ink.css'
import type { ReplyPair } from './prompt-suggestion'
import './SuggestedReplies.css'

function locate(root: Element, quote: string): Range | null {
  for (const block of root.querySelectorAll('[data-choice-source] [data-citation-reply]')) {
    const visible = block.textContent.includes(quote) ? quote : quote.replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    const start = block.textContent.indexOf(visible)
    if (!visible || start < 0 || start !== block.textContent.lastIndexOf(visible)) continue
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
  }
  return null
}

interface Line { x: number; y: number; width: number; height: number; hidden: boolean }

function strokes(range: Range, origin: DOMRect, viewport: DOMRect): Line[] {
  const lines: Line[] = []
  for (const rect of range.getClientRects()) {
    if (!rect.width || rect.left < viewport.left || rect.right > viewport.right) continue
    const x = rect.left - origin.left
    const y = rect.top - origin.top
    // 加粗、链接跨行时先给出它每行的外框，再给里面的文字，所以要回头找同一行，不能只看上一个
    const same = lines.find(line => Math.abs(line.y + line.height / 2 - y - rect.height / 2) < rect.height / 2 && x >= line.x)
    if (same) same.width = Math.max(same.width, x + rect.width - same.x)
    else lines.push({ x, y, width: rect.width, height: rect.height, hidden: rect.top < viewport.top || rect.bottom > origin.top })
  }
  return lines
}

function arrow(line: Line, button: DOMRect, origin: DOMRect, left: boolean, footer?: DOMRect): string {
  const bottom = line.y + line.height
  if (bottom < -260) return ''
  const y = Math.max(bottom + 5, footer ? footer.bottom - origin.top + 2 : -54)
  if (y > -32) return ''
  const direction = left ? -1 : 1
  const end = button.left - origin.left + button.width * (left ? 0.76 : 0.54)
  // 起笔取靠近目标的高亮边缘；折行后末行很短时，仍从按钮内侧向外弯。
  const near = Math.max(line.x, Math.min(line.x + line.width, end - direction * 58))
  const distance = Math.min(145, Math.max(44, (end - near) * direction))
  const x = end - direction * distance
  return `M${x} ${y} Q${end - direction * 16} ${y + 5} ${end} -7 m${-12 * direction} -4 l${12 * direction} 4 l${3 * direction} -13`
}

export function SuggestedReplies({ pair, onChoose }: { pair: ReplyPair; onChoose: (text: string, edit: boolean) => Promise<void> }): JSX.Element {
  const ink = useStore(s => s.settings?.suggestionInk ?? 'green')
  const row = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [drawing, setDrawing] = useState<{ lines: Line[]; path: string }>({ lines: [], path: '' })
  const [hover, setHover] = useState(false)
  const [pointing, setPointing] = useState(false)
  useLayoutEffect(() => {
    const bar = row.current
    const view = bar?.closest('.v3-composer')?.parentElement?.querySelector(':scope > .v3-conv')
    if (!bar || !view) return
    let frame = 0
    let range: Range | null = null
    let source: Element | null = null
    const draw = (): void => {
      frame = 0
      if (!range || range.collapsed || !range.startContainer.isConnected) range = locate(view, pair.quote)
      const current = view.querySelector('[data-choice-source]')
      if (current !== source) {
        if (source) resize.unobserve(source)
        source = current
        if (source) resize.observe(source)
      }
      const origin = bar.getBoundingClientRect()
      const lines = range ? strokes(range, origin, view.getBoundingClientRect()) : []
      const last = lines.findLast(line => !line.hidden)
      const target = pair.target !== null && bar.querySelectorAll('button')[pair.target]
      const footer = source?.querySelector('.v3-turn-meta')?.getBoundingClientRect()
      setDrawing({ lines, path: last && target ? arrow(last, target.getBoundingClientRect(), origin, pair.target === 0, footer) : '' })
    }
    const schedule = (): void => { frame ||= requestAnimationFrame(draw) }
    const move = (event: Event): void => {
      const { clientX, clientY } = event as PointerEvent
      range ??= locate(view, pair.quote)
      setHover(!!range && Array.from(range.getClientRects()).some(r => clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom))
    }
    const leave = (): void => setHover(false)
    const resize = new ResizeObserver(schedule)
    resize.observe(view)
    resize.observe(bar)
    if (bar.parentElement) resize.observe(bar.parentElement)
    const stream = view.querySelector('.v3-stream')
    if (stream) resize.observe(stream, { box: 'border-box' })
    const changes = new MutationObserver(records => {
      if (records.some(record => record.type !== 'attributes')) range = null
      schedule()
    })
    changes.observe(view, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'data-choice-source'] })
    view.addEventListener('transitionend', schedule, true)
    view.addEventListener('animationend', schedule, true)
    view.addEventListener('scroll', schedule, true)
    view.addEventListener('pointermove', move)
    view.addEventListener('pointerleave', leave)
    draw()
    return () => {
      cancelAnimationFrame(frame)
      view.removeEventListener('transitionend', schedule, true)
      view.removeEventListener('animationend', schedule, true)
      changes.disconnect()
      resize.disconnect()
      view.removeEventListener('scroll', schedule, true)
      view.removeEventListener('pointermove', move)
      view.removeEventListener('pointerleave', leave)
    }
  }, [pair])
  const sweep = inkSweep(drawing.lines.map(line => line.width + 6))
  return (
    <div className="suggested-replies" data-pointed={pair.target !== null || undefined} data-suggestion-ink={ink} ref={row} data-testid="suggested-replies">
      <svg aria-hidden="true" className="reply-ink" data-hover={hover || pointing || undefined}>
        {drawing.lines.some(line => !line.hidden) && <g className="ink-sweep" style={{ '--ink-ms': `${sweep.ms}ms` } as CSSProperties}>
          {drawing.lines.map(({ x, y, width, height, hidden }, i) => !hidden && (
            <path key={i} transform={`translate(${x - 3} ${y}) scale(${(width + 6) / 100} ${height / 20})`} d={`M1 2 Q42 ${i % 2 ? 4 : 0} 100 1 L99 18 Q51 20 0 19 Z`}
              style={{ '--ink-from': sweep.parts[i].from, '--ink-span': sweep.parts[i].span } as CSSProperties} />
          ))}
        </g>}
        {drawing.path && <path className="reply-pointer" d={drawing.path} />}
      </svg>
      {pair.choices.map((text, index) => (
        <button key={text} type="button" title={text} data-target={pair.target === index || undefined} disabled={busy}
          onPointerEnter={() => setPointing(pair.target === index)} onPointerLeave={() => setPointing(false)}
          onFocus={() => setPointing(pair.target === index)} onBlur={() => setPointing(false)} onClick={async event => {
            setBusy(true)
            try { await onChoose(text, event.ctrlKey || event.metaKey) } finally { setBusy(false) }
          }}>
          <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M10 15V5m-4.5 4.5L10 5l4.5 4.5" /></svg>
          <span>{text}</span>
        </button>
      ))}
    </div>
  )
}

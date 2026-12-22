import type { Turn } from '../../../../shared/turns'
import tokens from '../../design/tokens.json'
import { turnFindText } from './session-find'
import type { GhostRun } from './timeline-flight'

// 只为限制排版开销；截断的那条后面直接接下一条
const GHOST_CHARS_MAX = 1600
// 高度下限的取值都偏小：真实的字更宽、行更高
const GHOST_UNIT_PX = 5.5
const GHOST_LINE_PX = 18
const GHOST_PAD_PX = 16

interface GhostText {
  text: string
  /** 每行文字的宽度，全角字算 2 */
  units: number[]
  width: number
  minHeight: number
}

const texts = new WeakMap<Turn, GhostText>()

function lineUnits(line: string): number {
  let units = 0
  for (let at = 0; at < line.length; at += 1) units += line.charCodeAt(at) > 0x2e7f ? 2 : 1
  return units
}

function minTextHeight(entry: GhostText, width: number): number {
  if (!entry.text) return 0
  if (entry.width !== width) {
    const room = Math.max(1, width / GHOST_UNIT_PX)
    entry.width = width
    entry.minHeight = entry.units.reduce((lines, units) => lines + Math.max(1, Math.ceil(units / room)), 0) * GHOST_LINE_PX + GHOST_PAD_PX
  }
  return entry.minHeight
}

function columnWidth(box: HTMLElement): number {
  return Math.min(box.clientWidth, parseFloat(document.documentElement.style.getPropertyValue('--size-chat')) || tokens.size.chat)
}

function ghostText(turn: Turn): GhostText {
  let entry = texts.get(turn)
  if (!entry) {
    const text = turnFindText(turn)
      .replace(/\0/g, '\n')
      .replace(/^\s*(`{3,}|~{3,}).*$/gm, '')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s{0,3}>\s?/gm, '')
      .replace(/^(\s*)[-*+]\s+/gm, '$1• ')
      .replace(/(\*\*|__|`)/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, GHOST_CHARS_MAX)
    entry = { text, units: text.split('\n').map(lineUnits), width: 0, minHeight: 0 }
    texts.set(turn, entry)
  }
  return entry
}

interface GhostCell {
  el: HTMLDivElement
  body: HTMLDivElement
  index: number
  text: string
  kind: string
}

export interface GhostLayer {
  /** 返回画出的行数。整个过程只写不读：跳转每帧都在改列表，读一次高度就会强制重排整个列表 */
  paint(box: HTMLElement, item: (index: number) => Turn | null, layout: (minHeight: (index: number) => number) => readonly GhostRun[]): number
  clear(): void
}

export function createGhostLayer(host: HTMLElement): GhostLayer {
  const layer = document.createElement('div')
  layer.className = 'v3-flight-ghosts'
  layer.setAttribute('aria-hidden', 'true')
  const groups: HTMLDivElement[] = []
  const cells: GhostCell[] = []
  const groupAt = (slot: number): HTMLDivElement => {
    const existing = groups[slot]
    if (existing) return existing
    const group = document.createElement('div')
    group.className = 'v3-flight-ghosts__run'
    layer.appendChild(group)
    groups.push(group)
    return group
  }
  const createCell = (): GhostCell => {
    const el = document.createElement('div')
    el.className = 'v3-flight-ghost'
    const frame = document.createElement('div')
    frame.className = 'v3-flight-ghost__frame'
    const body = document.createElement('div')
    body.className = 'v3-flight-ghost__body'
    frame.appendChild(body)
    el.appendChild(frame)
    const cell: GhostCell = { el, body, index: -1, text: '', kind: '' }
    cells.push(cell)
    return cell
  }
  return {
    paint(box, item, layout) {
      if (layer.parentElement !== host) host.appendChild(layer)
      layer.style.top = `${box.offsetTop}px`
      layer.style.left = `${box.offsetLeft}px`
      layer.style.width = `${box.clientWidth}px`
      layer.style.height = `${box.clientHeight}px`
      const width = columnWidth(box)
      const runs = layout((index) => {
        const turn = item(index)
        return turn ? minTextHeight(ghostText(turn), width) : 0
      })
      const wanted = new Set(runs.flatMap((run) => run.rows))
      const kept = new Map(cells.filter((cell) => wanted.has(cell.index)).map((cell) => [cell.index, cell]))
      const spare = cells.filter((cell) => !wanted.has(cell.index))
      runs.forEach((run, slot) => {
        const group = groupAt(slot)
        group.hidden = false
        group.dataset.align = run.align
        group.style.height = `${run.height}px`
        group.style.transform = `translate3d(0, ${run.align === 'end' ? run.at - run.height : run.at}px, 0)`
        for (const index of run.rows) {
          const turn = item(index)
          if (!turn) continue
          const { text } = ghostText(turn)
          const kind = turn.kind === 'user' ? 'user' : 'reply'
          const cell = kept.get(index) ?? spare.pop() ?? createCell()
          if (cell.text !== text) cell.body.textContent = cell.text = text
          if (cell.kind !== kind) cell.el.dataset.kind = cell.kind = kind
          if (cell.index !== index) cell.el.style.order = String(cell.index = index)
          if (cell.el.parentElement !== group) group.appendChild(cell.el)
          cell.el.hidden = false
        }
      })
      for (const cell of spare) cell.el.hidden = true
      for (const group of groups.slice(runs.length)) group.hidden = true
      layer.hidden = wanted.size === 0
      return wanted.size
    },
    clear() {
      for (const group of groups) group.hidden = true
      layer.remove()
    }
  }
}

import type { Element, ElementContent, Root, RootContent } from 'hast'

const WIDTH_SUFFIX = /\|\s*(\d{1,5}(?:\.\d+)?)(%|px)?\s*$/
const COLUMN_PX = 768
const FULL_ROW_PERCENT = 90
const OWN_LINE = new Set(['br', 'ul', 'ol', 'p', 'pre', 'div', 'table', 'blockquote'])

const isBlank = (node: ElementContent): boolean => node.type === 'text' && !node.value.trim()

interface Width { percent: number; relative: boolean }

function imageWidth(node: ElementContent): Width | null {
  if (node.type !== 'element') return null
  if (node.tagName === 'a' && node.children.length === 1) return imageWidth(node.children[0])
  const match = node.tagName === 'img' ? WIDTH_SUFFIX.exec(String(node.properties.alt ?? '')) : null
  if (!match || !Number(match[1])) return null
  const relative = match[2] === '%'
  return { percent: relative ? Number(match[1]) : Number(match[1]) / COLUMN_PX * 100, relative }
}

const sharesLine = (node: ElementContent | undefined): boolean =>
  node !== undefined && !(node.type === 'element' && OWN_LINE.has(node.tagName))

const lineBreak = (): Element => ({ type: 'element', tagName: 'br', properties: {}, children: [] })

function separateRows(children: readonly ElementContent[]): ElementContent[] {
  const out: ElementContent[] = []
  let index = 0
  while (index < children.length) {
    const row: ElementContent[] = []
    let end = index
    let total = 0
    let line = 0
    for (let at = index; at < children.length; at++) {
      const width = imageWidth(children[at])
      if (!width) { if (isBlank(children[at])) continue; break }
      row.push(...children.slice(end, at))
      if (width.relative && line && line + width.percent > 100) { row.push(lineBreak()); line = 0 }
      row.push(children[at])
      total += width.percent
      line += width.percent
      end = at + 1
    }
    if (end === index) { out.push(children[index++]); continue }
    const full = total >= FULL_ROW_PERCENT
    if (full && sharesLine(children.slice(0, index).findLast((node) => !isBlank(node)))) out.push(lineBreak())
    out.push(...row)
    if (full && sharesLine(children.slice(end).find((node) => !isBlank(node)))) out.push(lineBreak())
    index = end
  }
  return out
}

function visit(nodes: readonly (RootContent | ElementContent)[]): void {
  for (const node of nodes) {
    if (node.type !== 'element') continue
    visit(node.children)
    if (node.children.some(imageWidth)) node.children = separateRows(node.children)
  }
}

/** 写了宽度的图限高后会变窄。按写的宽度分行，占满一行的一组图单独成行，窄了也不会多挤一张图或文字进来。 */
export function rehypeImageRows() {
  return (tree: Root): void => visit(tree.children)
}

import type { Element, Root } from 'hast'

const ROMAN = [
  [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'],
  [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']
] as const

function label(value: number, depth: number): string {
  if (depth === 0 || value < 1) return String(value)
  let result = ''
  if (depth === 1) {
    while (value > 0) {
      value--
      result = String.fromCharCode(97 + value % 26) + result
      value = Math.floor(value / 26)
    }
    return result
  }
  if (value > 3999) return String(value)
  for (const [unit, numeral] of ROMAN) {
    result += numeral.repeat(Math.floor(value / unit))
    value %= unit
  }
  return result
}

// Chromium omits ::marker from text selections. Keep the marker in the first
// line of prose, including loose lists where the first line lives inside a p.
function numberItem(item: Element, value: number, depth: number): void {
  const classes = item.properties.className
  if (Array.isArray(classes) && classes.includes('task-list-item')) return
  const first = item.children.find(child => child.type !== 'text' || child.value.trim())
  if (first?.type === 'element' && /^(pre|table|blockquote|ul|ol|hr|div)$/.test(first.tagName)) return
  const line = first?.type === 'element' && /^(p|h[1-6])$/.test(first.tagName) ? first : item
  item.properties.dataNumbered = ''
  line.children.unshift({
    type: 'element', tagName: 'span', properties: { className: ['v3-list-number'], ariaHidden: 'true' },
    children: [{ type: 'text', value: `${label(value, depth)}. ` }]
  })
}

function visitLists(parent: Root | Element, depth: number): void {
  const ordered = parent.type === 'element' && parent.tagName === 'ol'
  const nested = ordered || (parent.type === 'element' && parent.tagName === 'ul')
  const start = ordered ? Number(parent.properties.start) : 1
  let next = Number.isSafeInteger(start) ? start : 1
  for (const child of parent.children) {
    if (child.type !== 'element') continue
    if (ordered && child.tagName === 'li') {
      const value = Number(child.properties.value)
      if (Number.isSafeInteger(value)) next = value
      numberItem(child, next++, depth)
    }
    visitLists(child, nested ? depth + 1 : depth)
  }
}

export function rehypeListMarkers() {
  return (tree: Root): void => visitLists(tree, 0)
}

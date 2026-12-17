// GFM 的裸链接只在空白处结束，「https://a.com/，后面的中文」会把全角标点和后文都吞进链接。
// 这里在 remark-gfm 之后把裸链接切在第一个全角/中文标点处，标点和后文还原成普通文字。

type MdNode = {
  type: string
  value?: string
  url?: string
  title?: string | null
  children?: MdNode[]
  position?: { start?: { offset?: number } }
}

export type AutolinkPiece = { kind: 'link'; text: string; url: string } | { kind: 'text'; text: string }

// 中日韩符号与标点、全角 ASCII 标点、半角片假名标点，以及中文里常用的弯引号、省略号、破折号。
const CJK_TERMINATOR = /[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\u2018\u2019\u201c\u201d\u2026\u2014]/
const LINK_START = /https?:\/\/|www\./i
const LINK_HEAD = /^(?:https?:\/\/|www\.)/i
const USABLE_LINK = /^(?:https?:\/\/|www\.)[-\w]+(?:\.[-\w]+)+/i

function trimTrailing(url: string): string {
  let end = url.length
  for (;;) {
    const last = url[end - 1]
    if (last === undefined) break
    if ('.,:;!?*_~\'"&]}'.includes(last)) { end -= 1; continue }
    if (last === ')') {
      const head = url.slice(0, end)
      if (head.split('(').length < head.split(')').length) { end -= 1; continue }
    }
    break
  }
  return url.slice(0, end)
}

function linkPiece(text: string): AutolinkPiece {
  if (!USABLE_LINK.test(text)) return { kind: 'text', text }
  return { kind: 'link', text, url: /^www\./i.test(text) ? `http://${text}` : text }
}

/** 把一段裸链接文字切成「链接 + 文字 + 链接 …」。没有全角标点时原样返回一个链接。 */
export function splitAutolinkLiteral(literal: string): AutolinkPiece[] {
  const pieces: AutolinkPiece[] = []
  let rest = literal
  while (rest) {
    const cut = rest.search(CJK_TERMINATOR)
    if (cut < 0) {
      pieces.push(linkPiece(rest))
      break
    }
    const head = trimTrailing(rest.slice(0, cut))
    if (!head) {
      pieces.push({ kind: 'text', text: rest })
      break
    }
    pieces.push(linkPiece(head))
    const tail = rest.slice(head.length)
    const next = tail.search(LINK_START)
    pieces.push({ kind: 'text', text: next < 0 ? tail : tail.slice(0, next) })
    rest = next < 0 ? '' : tail.slice(next)
  }
  const merged: AutolinkPiece[] = []
  for (const piece of pieces) {
    const last = merged[merged.length - 1]
    if (piece.kind === 'text' && last?.kind === 'text') merged[merged.length - 1] = { kind: 'text', text: last.text + piece.text }
    else merged.push(piece)
  }
  return merged
}

function literalOf(node: MdNode, source: string): string | null {
  if (node.type !== 'link' || node.title || node.children?.length !== 1) return null
  const child = node.children[0]
  if (child.type !== 'text' || typeof child.value !== 'string') return null
  const text = child.value
  if (node.url !== text && node.url !== `http://${text}`) return null
  if (!LINK_HEAD.test(text)) return null
  // 尖括号自动链接 <https://…> 由作者明确划定了范围，不动。
  const offset = node.position?.start?.offset
  if (typeof offset === 'number' && source[offset] === '<') return null
  return text
}

function rewrite(parent: MdNode, source: string): void {
  const children = parent.children
  if (!children) return
  for (let index = 0; index < children.length; index += 1) {
    const node = children[index]
    const literal = literalOf(node, source)
    if (literal === null) {
      rewrite(node, source)
      continue
    }
    const pieces = splitAutolinkLiteral(literal)
    if (pieces.length === 1 && pieces[0].kind === 'link') continue
    const replacement: MdNode[] = pieces.map((piece) =>
      piece.kind === 'link'
        ? { type: 'link', url: piece.url, title: null, children: [{ type: 'text', value: piece.text }] }
        : { type: 'text', value: piece.text }
    )
    children.splice(index, 1, ...replacement)
    index += replacement.length - 1
  }
}

export function remarkCjkAutolinkBoundary() {
  return (tree: MdNode, file: { value?: unknown }): void => {
    rewrite(tree, typeof file.value === 'string' ? file.value : '')
  }
}

import { parseHTML } from 'linkedom'
import { Readability } from '@mozilla/readability'
import TurndownService from 'turndown'

// linkedom 把 parseHTML 声明成返回 DOM 的 Window，但主进程不带 dom lib，Window 只剩 @types/trusted-types 补的那份，看不到 document。这里只描述本文件用到的部分。
interface ParsedNode {
  textContent: string | null
  innerHTML: string
  getAttribute(name: string): string | null
  querySelector(selectors: string): ParsedNode | null
  querySelectorAll(selectors: string): Iterable<ParsedNode>
  remove(): void
  replaceWith(text: string): void
  nodeName: string
  parentNode: ParsedNode | null
}

interface ParsedDocument extends ParsedNode {
  title: string
  body: ParsedNode
  documentElement: ParsedNode
  cloneNode(deep: boolean): unknown
}

function parseDocument(html: string): ParsedDocument {
  return (parseHTML(html) as unknown as { document: ParsedDocument }).document
}

const DROP = 'script,style,noscript,template,nav,footer,aside,form,iframe,svg,[role=navigation],[aria-hidden=true],[hidden]'

function publicLink(raw: string, base: string): string | null {
  try {
    const url = new URL(raw, base)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 8192 ? url.href : null
  } catch { return null }
}

function angleUrl(href: string): string {
  return `<${href.replace(/>/g, '%3E')}>`
}

function collapse(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim()
}

function attribute(node: { getAttribute(name: string): string | null | undefined }, name: string): string {
  return collapse(node.getAttribute(name))
}

function codeBlock(node: ParsedNode, lineBreak: string): string {
  // 有些站点的代码块用 <br> 换行，textContent 不会给它换行符
  for (const br of node.querySelectorAll('br')) br.replaceWith('\n')
  const code = (node.textContent ?? '').replace(/\r\n?/g, '\n').trim()
  if (!code) return ''
  const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((match) => match[0].length + 1)))
  const language = (node.querySelector('code')?.getAttribute('class') ?? node.getAttribute('class') ?? '').match(/language-(\S+)/)?.[1] ?? ''
  return `${fence}${language}${lineBreak}${code.replace(/\n/g, lineBreak)}${lineBreak}${fence}`
}

const CELL_END = '\u0001'
const ROW_END = '\u0002'
const MAX_COLSPAN = 20

function ancestor(node: ParsedNode, names: readonly string[]): ParsedNode | null {
  let parent = node.parentNode
  while (parent && !names.includes(parent.nodeName)) parent = parent.parentNode
  return parent
}

function converter(base: string): TurndownService {
  const markdown = new TurndownService({ headingStyle: 'atx', hr: '---', br: '', bulletListMarker: '-', codeBlockStyle: 'fenced' })
  const rule = (name: string, filter: string[], replacement: (content: string, node: ParsedNode) => string): void => {
    markdown.addRule(name, { filter: filter as TurndownService.Filter, replacement: (content, node) => replacement(content, node as unknown as ParsedNode) })
  }
  // 套着别的表格的是排版用的，按普通块输出
  const layouts = new Map<ParsedNode, boolean>()
  const dataCell = (node: ParsedNode | null): boolean => {
    const table = node && ancestor(node, ['TABLE'])
    if (!table) return false
    let layout = layouts.get(table)
    if (layout === undefined) layouts.set(table, layout = table.querySelector('table') !== null)
    return !layout
  }
  const inDataCell = (node: ParsedNode): boolean => dataCell(ancestor(node, ['TD', 'TH']))
  const numbers = new WeakMap<ParsedNode, number>()

  rule('link', ['a'], (content, node) => {
    const href = publicLink(attribute(node, 'href'), base)
    if (!href) return content
    const label = collapse(content).replace(/\\([\\`*_~[\]])/g, '$1')
    return label ? `[${label}](${angleUrl(href)})` : ''
  })
  rule('image', ['img'], (_content, node) => {
    const src = publicLink(attribute(node, 'src'), base)
    return src ? `![${attribute(node, 'alt')}](${angleUrl(src)})` : ''
  })
  rule('heading', ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'], (content, node) => {
    const text = collapse(content)
    return text ? `\n\n${'#'.repeat(Number(node.nodeName[1]))} ${text}\n\n` : ''
  })
  rule('strike', ['del', 's', 'strike'], (content) => content.trim() ? `~~${content}~~` : '')
  rule('list', ['ul', 'ol'], (content, node) => {
    const gap = node.parentNode?.nodeName === 'LI' ? '\n' : '\n\n'
    return gap + content + gap
  })
  rule('item', ['li'], (content, node) => {
    const list = node.parentNode
    let marker = '- '
    if (list?.nodeName === 'OL') {
      const number = numbers.get(list) ?? (Number.parseInt(list.getAttribute('start') ?? '', 10) || 1)
      numbers.set(list, number + 1)
      marker = `${number}. `
    }
    return `${marker}${content.trim().replace(/\n(?=[^\n])/g, `\n${' '.repeat(marker.length)}`)}\n`
  })
  rule('break', ['br'], (_content, node) => inDataCell(node) ? '<br>' : '\n')
  rule('pre', ['pre'], (_content, node) => {
    if (inDataCell(node)) return codeBlock(node, '<br>')
    const code = codeBlock(node, '\n')
    return code && `\n\n${code}\n\n`
  })
  rule('cell', ['td', 'th'], (content, node) => {
    if (!dataCell(node)) return `\n\n${content}\n\n`
    const span = Math.min(MAX_COLSPAN, Number.parseInt(node.getAttribute('colspan') ?? '', 10) || 1)
    return collapse(content).replace(/\|/g, '\\|') + CELL_END.repeat(Math.max(1, span))
  })
  rule('row', ['tr'], (content, node) => dataCell(node) ? content + ROW_END : content)
  // 压缩过的 HTML 省掉 </th></tr>，linkedom 会把后面的 tbody 套进最后一个单元格，这里先把那一行收尾
  rule('section', ['thead', 'tbody', 'tfoot'], (content, node) => inDataCell(node) ? CELL_END + ROW_END + content : content)
  rule('table', ['table'], (content) => {
    const rows = content.split(ROW_END)
    const after = rows.pop() ?? ''
    const cells = rows.map((row) => row.split(CELL_END).slice(0, -1).map((cell) => cell.trim())).filter((row) => row.some(Boolean))
    const width = Math.max(0, ...cells.map((row) => row.length))
    const lines = cells.map((row) => `| ${[...row, ...Array<string>(width - row.length).fill('')].join(' | ')} |`)
    if (lines.length) lines.splice(1, 0, `|${' --- |'.repeat(width)}`)
    return `\n\n${[lines.join('\n'), after.trim()].filter(Boolean).join('\n\n')}\n\n`
  })
  return markdown
}

export function extractHtml(html: string, url: string) {
  if (html.length > 2_000_000) throw new Error('HTML 超过 2,000,000 字符解析上限')
  const document = parseDocument(html)
  const meta = (names: string[]): string | undefined => {
    for (const name of names) {
      const value = document.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.getAttribute('content')?.trim()
      if (value) return value.slice(0, 200)
    }
    return undefined
  }
  const publishedAt = meta(['article:published_time', 'datePublished', 'date'])
  const modifiedAt = meta(['article:modified_time', 'dateModified', 'last-modified'])
  const title = document.title.trim()
  let content: string | undefined
  try {
    content = new Readability(document.cloneNode(true) as unknown as ConstructorParameters<typeof Readability>[0], { maxElemsToParse: 30_000, keepClasses: false }).parse()?.content ?? undefined
  } catch { }
  const root = content ? parseDocument(`<html><body>${content}</body></html>`).body : document.querySelector('main,article,[role=main]') ?? document.body ?? document.documentElement
  for (const el of root.querySelectorAll(DROP)) el.remove()
  const links: Array<{ title: string; url: string }> = []
  const seen = new Set<string>()
  for (const anchor of root.querySelectorAll('a[href]')) {
    const target = publicLink(anchor.getAttribute('href') ?? '', url)
    if (!target || seen.has(target)) continue
    seen.add(target)
    links.push({ title: (anchor.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), url: target })
    if (links.length === 500) break
  }
  const text = converter(url).turndown(root as unknown as TurndownService.Node).replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return { title, text, links, ...(publishedAt ? { publishedAt } : {}), ...(modifiedAt ? { modifiedAt } : {}) }
}

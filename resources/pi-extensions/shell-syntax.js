import { forEachChild, parse } from './generated/unbash.mjs'

// cd C:\a\&& … 里的 \& 在 bash 是转义，但写的人多半当成路径结尾；两种读法都要防，不交给语法树
const WINDOWS_PATH_END = /(?:\b[a-z]:[^\s;&|]*|\\[^\s;&|]+)\\[;&|]/i
const QUOTED = /'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g
const CACHE_MAX = 64
const cache = new Map()

function read(text) {
  const words = []
  const headers = []
  const subs = []
  const heredocs = []
  let broken = false
  const walk = (node, depth, body) => {
    if (broken) return
    if (node.errors?.length) { broken = true; return }
    let next = depth
    let inside = body
    switch (node.type) {
      case 'CommandExpansion':
      case 'ArithmeticCommandExpansion':
      case 'ProcessSubstitution': {
        const plain = text[node.pos] === '`' ? text.slice(node.pos + 1, node.end - 1) : text.slice(node.pos + 2, node.end - 1)
        const inner = node.script?.source ?? plain
        if (body) body.subs.push(inner)
        else if (depth === 0) subs.push(inner)
        // 反引号里转义过的脚本，位置对应解码后的文本，不能再拿来切原文
        if (node.script?.source !== undefined) { if (parseErrors(node.script)) broken = true; return }
        next = depth + 1
        inside = null
        break
      }
      case 'Unknown':
        broken = true
        return
      case 'HereDoc':
        if (!node.closing || !node.delimiter) { broken = true; return }
        inside = { at: node.pos, end: node.end, start: node.body.pos, tag: node.closing.pos, stop: node.closing.end, body: text.slice(node.body.pos, node.body.end).replace(/\r?\n$/, ''), quoted: node.delimiter.quoted, nested: depth > 0, subs: [] }
        heredocs.push(inside)
        if (depth === 0) words.push([node.pos, node.end])
        break
      case 'Word':
      case 'Assignment':
      case 'Redirect':
      case 'HereString':
      case 'TestCommand':
      case 'ArithmeticCommand':
        if (depth === 0 && !body) {
          words.push([node.pos, node.end])
          if (WINDOWS_PATH_END.test(text.slice(node.pos, node.end).replace(QUOTED, "''"))) broken = true
        }
        break
      case 'For':
      case 'Select':
      case 'ArithmeticFor':
        // 去掉结尾的 ; do，否则最后一个循环值会粘上分号
        if (depth === 0) headers.push([node.pos, node.body.pos, text.slice(node.pos, node.body.pos).replace(/[;\s]\s*do\s*$/, '')])
        break
      case 'Function':
        if (depth === 0) headers.push([node.pos, node.body.pos, text.slice(node.pos, node.body.pos)])
        break
      case 'CaseItem':
        if (depth === 0) headers.push([node.pos, node.body.pos, `case in ${text.slice(node.pos, node.body.pos)}`])
        break
      case 'Case': {
        const end = node.items[0]?.pos ?? node.end
        if (depth === 0) headers.push([node.pos, end, text.slice(node.pos, end)])
        break
      }
    }
    forEachChild(node, (child) => { walk(child, next, inside) })
  }
  walk(parse(text), 0, null)
  if (broken) return null
  const byStart = (a, b) => a[0] - b[0] || b[1] - a[1]
  return { words: words.sort(byStart), headers: headers.sort(byStart), subs, heredocs: heredocs.sort((a, b) => a.start - b.start) }
}

function parseErrors(node) {
  let bad = Boolean(node.errors?.length)
  forEachChild(node, (child) => { bad ||= parseErrors(child) })
  return bad
}

// 语法树读不通时返回 null，调用方退回逐字扫描的旧办法
function analyze(text) {
  if (cache.has(text)) return cache.get(text)
  let result = null
  try { result = read(text) } catch {}
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value)
  cache.set(text, result)
  return result
}

export function posixSegments(text) {
  const info = analyze(text)
  if (!info) return null
  const { words, headers, heredocs } = info
  const parts = []
  let current = ''
  let word = 0
  let header = 0
  const flush = (sep) => { parts.push({ text: current, sep }); current = '' }
  for (let i = 0; i < text.length; i++) {
    while (header < headers.length && headers[header][0] < i) header += 1
    if (headers[header]?.[0] === i && headers[header][1] > i) {
      if (current.trim()) flush(';')
      current = headers[header][2]
      flush(';')
      i = headers[header][1] - 1
      continue
    }
    while (word < words.length && (words[word][0] < i || words[word][1] <= i)) word += 1
    if (words[word]?.[0] === i) { current += text.slice(i, words[word][1]); i = words[word][1] - 1; continue }
    const ch = text[i]
    if (ch === '#') { while (i + 1 < text.length && text[i + 1] !== '\n') i += 1; continue }
    if (ch === '\\' && i + 1 < text.length) { current += ch + text[++i]; continue }
    if (ch === '\n') {
      let stop = -1
      for (const doc of heredocs) if (doc.start === (stop < 0 ? i : stop) + 1) stop = doc.stop
      if (stop >= 0) { current += text.slice(i, stop); i = stop }
      flush('\n')
      continue
    }
    const two = text.slice(i, i + 2)
    if (two === '&&' || two === '||') { flush(two); i += 1; continue }
    if (ch === ';' || ch === '&' || ch === '|') { flush(ch); continue }
    // 走到这里的右括号只会是子 shell 的结尾，留着会粘到最后一个参数上
    current += ch === ')' ? ' ' : ch
  }
  flush('')
  return parts
}

export function posixSubstitutions(text) {
  const info = analyze(text)
  return info ? [...info.subs, ...info.heredocs.filter((doc) => !doc.nested).flatMap((doc) => doc.subs)] : null
}

// 只认单条简单命令；带 then、do、{ 这类前缀的片段读不通，由旧办法分词
export function posixWords(text) {
  if (!/["'\\$`({]/.test(text) || !analyze(text)) return null
  const script = parse(text)
  const node = script.commands.length === 1 && !script.commands[0].background ? script.commands[0].command : null
  if (node?.type !== 'Command') return null
  const spans = []
  const add = (from, to) => { if (to > from) spans.push({ 0: text.slice(from, to), index: from }) }
  for (const item of [...node.prefix, ...(node.name ? [node.name] : []), ...node.suffix]) {
    const target = item.type === 'Redirect' || item.type === 'HereString' ? item.target : undefined
    const operator = target ? text.slice(item.pos, target.pos).trimEnd() : ''
    if (target && operator.length < target.pos - item.pos) { add(item.pos, item.pos + operator.length); add(target.pos, target.end) }
    else add(item.pos, item.end)
  }
  return spans.sort((a, b) => a.index - b.index)
}

/**
 * live 是去掉 heredoc 正文后的命令，结束标记留着，否则 live 自己就读不通了。每个 heredoc 给出正文、
 * 正文里仍会执行的命令替换，以及它在 live 里的位置：at 起始、tail 开头写法之后、eol 所在行末尾。
 */
export function posixHeredocs(text) {
  const info = analyze(text)
  if (!info) return null
  const cuts = info.heredocs.map((doc) => [doc.start, doc.tag])
  const shift = (pos) => pos - cuts.reduce((sum, [from, to]) => sum + (to <= pos ? to - from : 0), 0)
  let live = ''
  let last = 0
  for (const [from, to] of cuts) { live += text.slice(last, Math.max(last, from)); last = Math.max(last, to) }
  live += text.slice(last)
  // 同一行开了几个 heredoc 时，正文一个接一个，行末都是第一个正文之前
  const lineEnds = []
  for (const [i, doc] of info.heredocs.entries()) lineEnds.push(i && info.heredocs[i - 1].stop === doc.start - 1 ? lineEnds[i - 1] : doc.start - 1)
  return { live, docs: info.heredocs.map((doc, i) => ({ ...doc, at: shift(doc.at), tail: shift(doc.end), eol: shift(lineEnds[i]) })) }
}

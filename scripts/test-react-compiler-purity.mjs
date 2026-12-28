import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { transformSync } from 'oxc-transform-react'

// React Compiler 把渲染期表达式按 props/state/hook 返回值缓存；渲染期直接读外部可变值（时间、语言、store 快照、
// 窗口尺寸、主题、localStorage）的结果会被当成常量，不再刷新。这里用编译产物检查被编译的组件与 hook。
const toPath = (url) => new URL(url, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const renderer = toPath('../src/renderer/src/')
const shared = toPath('../src/shared/')

const IMPURE = /Date\.now\(\)|new Date\(\)|performance\.now\(\)|currentLang\(\)|\.getState\(\)|document\.(documentElement|activeElement|visibilityState)|getComputedStyle\(|window\.(innerWidth|innerHeight|devicePixelRatio)|matchMedia\(|localStorage\.getItem/

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...walk(path))
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|stories|d)\.tsx?$/.test(name)) out.push(path)
  }
  return out
}

function blockEnd(text, open) {
  let depth = 0
  for (let j = open; j < text.length; j++) {
    if (text[j] === '{') depth++
    else if (text[j] === '}' && --depth === 0) return j
  }
  return text.length
}

// 只留渲染期会执行的代码：去掉回调与事件处理函数体（它们在事件或副作用里执行，读到的是当时的值）。
function renderPath(text) {
  let res = ''
  let i = 0
  while (i < text.length) {
    const head = text.slice(i, i + 200)
    const block = /^(=>\s*\{|function\s*[\w$]*\s*\([^)]*\)\s*\{)/.exec(head)
    if (block) {
      i = blockEnd(text, i + block[0].length - 1) + 1
      res += ' FN '
      continue
    }
    const arrow = /^\([^()]*\)\s*=>\s*(?!\{)/.exec(head) || /^[\w$]+\s*=>\s*(?!\{)/.exec(head)
    if (arrow) {
      let depth = 0
      let j = i + arrow[0].length
      for (; j < text.length; j++) {
        const c = text[j]
        if ('([{'.includes(c)) depth++
        else if (')]}'.includes(c)) { if (depth === 0) break; depth-- }
        else if ((c === ',' || c === ';' || c === '\n') && depth === 0) break
      }
      res += ' FN '
      i = j
      continue
    }
    res += text[i++]
  }
  return res
}

// 函数体本身读外部可变值的具名辅助函数（组件里间接调用同样会被缓存）。
const impureHelpers = new Map()
for (const file of [...walk(renderer), ...walk(shared)]) {
  const src = readFileSync(file, 'utf8')
  for (const m of src.matchAll(/(?:^|\n)(?:export\s+)?(?:function\s+([a-z_$][\w$]*)\s*(?:<[^>]*>)?\(|const\s+([a-z_$][\w$]*)\s*=\s*(?:\([^)]*\)|[\w$]+)\s*(?::[^=\n]+)?=>)/g)) {
    const name = m[1] || m[2]
    if (/^use[A-Z]/.test(name)) continue
    const start = m.index + m[0].length
    const lineEnd = src.indexOf('\n', start)
    const brace = src.indexOf('{', start)
    const expressionBody = m[2] && (brace === -1 || (lineEnd !== -1 && brace > lineEnd))
    const body = expressionBody ? src.slice(start, lineEnd) : src.slice(brace, blockEnd(src, brace))
    const hit = body.match(IMPURE)
    if (hit) impureHelpers.set(name, hit[0])
  }
}

const offenders = []
const unnamedHooks = []
let compiledFiles = 0
let compiledFunctions = 0
for (const file of walk(renderer)) {
  const rel = relative(renderer, file).replaceAll('\\', '/')
  const source = readFileSync(file, 'utf8')
  for (const hit of source.matchAll(/^(?!\s*(?:\/\/|\*)).*?(?<!\bReact)\.use\(/gm)) unnamedHooks.push(`${rel}: ${hit[0].trim()}`)
  const result = transformSync(file, source, { jsx: 'preserve', reactCompiler: { panicThreshold: 'none' } })
  assert.equal(result.fatal, false, `${rel} 编译失败：${result.errors.map((e) => e.message).join('；')}`)
  const code = result.code
  let idx = code.indexOf('const $ = _c(')
  if (idx !== -1) compiledFiles++
  while (idx !== -1) {
    compiledFunctions++
    const fnStart = code.lastIndexOf('function', idx)
    const name = code.slice(fnStart + 8, code.indexOf('(', fnStart)).trim() || '(匿名)'
    let depth = 1
    let end = idx
    for (; end < code.length; end++) {
      if (code[end] === '{') depth++
      else if (code[end] === '}' && --depth === 0) break
    }
    const body = renderPath(code.slice(idx, end))
    const reads = new Set()
    const direct = body.match(new RegExp(IMPURE.source, 'g'))
    for (const hit of direct ?? []) reads.add(hit)
    for (const call of body.matchAll(/(?<![\w$.])([a-z_$][\w$]*)\(/g)) {
      if (impureHelpers.has(call[1])) reads.add(`${call[1]}()→${impureHelpers.get(call[1])}`)
    }
    if (reads.size) offenders.push(`${rel} ${name}: ${[...reads].join(', ')}`)
    idx = code.indexOf('const $ = _c(', end)
  }
}

assert.deepEqual(
  offenders,
  [],
  `这些被 React Compiler 编译的函数在渲染期读取外部可变值，结果会被缓存成旧值。把值放进 state/props/hook（如 useSyncExternalStore），或在函数体首行加 'use no memo' 并注明原因：\n${offenders.join('\n')}`
)
assert.deepEqual(
  unnamedHooks,
  [],
  `React Compiler 只认 use 加大写开头的 hook 名；.use() 会被当成普通调用缓存，重渲染时跳过并触发 React #311。改用 useAtom 这类具名 hook：\n${unnamedHooks.join('\n')}`
)
assert.ok(compiledFiles >= 300, `被编译的文件数异常偏少：${compiledFiles}`)
console.log(`React Compiler 纯度检查通过：${compiledFiles} 个文件、${compiledFunctions} 个函数被编译，渲染期无外部可变读取`)

#!/usr/bin/env node
import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import * as diffs from '@pierre/diffs'
import { toHtml } from 'hast-util-to-html'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const dir = await mkdtemp(join(tmpdir(), 'yan-shiki-'))
const outfile = join(dir, 'shiki-highlight.mjs')
await build({ entryPoints: [join(ROOT, 'src/renderer/src/lib/shiki-highlight.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error', external: ['@pierre/diffs', 'react'] })
const shiki = await import(pathToFileURL(outfile).href)
await rm(dir, { recursive: true, force: true })

let pass = 0
async function check(label, fn) {
  await fn()
  pass += 1
  process.stdout.write(`  ✓ ${label}\n`)
}

for (const lang of ['typescript', 'python', 'diff']) await shiki.loadShikiLanguage(lang)
const highlighter = await diffs.getSharedHighlighter({ themes: ['yan-syntax'], langs: ['typescript', 'python', 'diff'], preferredHighlighter: 'shiki-js' })

const SAMPLE = [
  '// 注释',
  'import { a } from "./a"',
  'export async function load(path: string): Promise<number> {',
  '  const value = `x${path}` + 42',
  '  return value.length',
  '}',
  'class Box<T> extends Base {}'
].join('\n')

await check('颜色只引用 CSS 变量，主题切换无需重新分词', () => {
  const html = toHtml(shiki.fullDocument(diffs, highlighter, SAMPLE, 'typescript'))
  const colors = new Set([...html.matchAll(/color:([^;"]+)/g)].map((m) => m[1].trim()))
  assert.ok(colors.size >= 5, `配色过少：${[...colors].join(' ')}`)
  for (const color of colors) assert.match(color, /^var\(--(syn-[a-z]+|fg|add|del|accent-t)\)$/)
  for (const name of ['comment', 'keyword', 'string', 'number', 'function', 'type']) assert.ok(colors.has(`var(--syn-${name})`), `缺少 ${name}`)
  assert.match(html, /font-style:italic/)
})

await check('流式逐字增量与整段分词结果一致', () => {
  for (const [lang, code] of [['typescript', SAMPLE], ['python', 'def f(x):\n    """doc"""\n    return x + 1\n# end'], ['diff', '--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new']]) {
    const incremental = shiki.createIncrementalDocument(diffs, highlighter, lang)
    let last
    for (let i = 1; i <= code.length; i += 3) last = incremental(code.slice(0, i))
    last = incremental(code)
    assert.equal(toHtml(last), toHtml(shiki.fullDocument(diffs, highlighter, code, lang)), lang)
    incremental.dispose()
  }
})

await check('内容被改写（非前缀增长）时重新分词', () => {
  const incremental = shiki.createIncrementalDocument(diffs, highlighter, 'typescript')
  incremental('const a = 1\nconst b')
  const rewritten = 'let z = "q"\n'
  assert.equal(toHtml(incremental(rewritten)), toHtml(shiki.fullDocument(diffs, highlighter, rewritten, 'typescript')))
  incremental.dispose()
})

await check('纯文本语言不进 Shiki，未知语言加载失败不抛出', async () => {
  for (const name of ['', 'text', 'TXT', 'plaintext', null, undefined]) assert.equal(shiki.shikiLanguage(name), null)
  assert.equal(shiki.shikiLanguage(' TS '), 'ts')
  await shiki.loadShikiLanguage('no-such-language-xyz')
  await shiki.loadShikiLanguage('typescript')
})

process.stdout.write(`${pass}/${pass} 通过\n`)

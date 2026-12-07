#!/usr/bin/env node
import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const dir = await mkdtemp(join(tmpdir(), 'yan-think-peek-'))
const outfile = join(dir, 'thinking-peek.mjs')
await build({ entryPoints: [join(ROOT, 'src/renderer/src/features/session/thinking-peek.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error' })
const { peekText, livePeekText } = await import(pathToFileURL(outfile).href)
await rm(dir, { recursive: true, force: true })

let pass = 0
function check(label, fn) {
  fn()
  pass++
  console.log(`  ✓ ${label}`)
}

check('收起预览从末句句首开始，不从半个词中间截', () => {
  const text = 'I looked at the report. The scroll container is probably the VList, so the stream element stays at the bottom and I will check the DOM next to find the right one.'
  const peek = peekText(text)
  assert.ok(peek.startsWith('The scroll container'), peek)
})
check('末句太短时往前补一句', () => {
  assert.equal(peekText('Checked the CSS for the title row. Done.'), 'Checked the CSS for the title row. Done.')
})
check('中文按句号切句，拼接不加空格', () => {
  assert.equal(peekText('先看标签栏实现。再量宽度。'), '先看标签栏实现。再量宽度。')
  assert.equal(peekText('第一段。\n\n最后一行里先读了组件和样式，确认当前标签的最大宽度来自滚动视口减去两侧渐隐。'), '最后一行里先读了组件和样式，确认当前标签的最大宽度来自滚动视口减去两侧渐隐。')
})
check('取最后一个非空行并去掉加粗标题星号', () => {
  assert.equal(peekText('前文\n**Planning the fix**\n\n'), 'Planning the fix')
})
check('超长句截到 160 字并保留句首', () => {
  const long = 'A'.repeat(200)
  assert.equal(peekText(long), 'A'.repeat(160))
})
check('运行中预览仍取最新加粗标题', () => {
  assert.equal(livePeekText('**Reading files**\nsome text\n\n**Comparing outputs**\nmore'), 'Comparing outputs')
})

console.log(`\n全部通过：${pass} 通过 / 0 失败`)

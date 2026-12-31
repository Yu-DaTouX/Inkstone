#!/usr/bin/env node
import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { build } from 'esbuild'
import { importTestBundle } from './lib/test-bundle.mjs'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const dir = await mkdtemp(join(tmpdir(), 'yan-md-blocks-'))
const outfile = join(dir, 'markdown-blocks.mjs')
const kbdOutfile = join(dir, 'markdown-kbd.mjs')
await build({ entryPoints: [join(ROOT, 'src/renderer/src/features/session/markdown-blocks.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error' })
await build({ entryPoints: [join(ROOT, 'src/renderer/src/features/session/markdown-kbd.ts')], bundle: true, platform: 'node', format: 'esm', outfile: kbdOutfile, logLevel: 'error' })
const { hasUnclosedFence, splitMarkdownBlocks, prepareStreamingMarkdown, revealClosedMermaid, skipLinkDestination, skipTableSeparator } = await import(pathToFileURL(outfile).href)
const { rehypeKbd } = await import(pathToFileURL(kbdOutfile).href)
await rm(dir, { recursive: true, force: true })

let pass = 0
function check(label, fn) {
  fn()
  pass += 1
  process.stdout.write(`  ✓ ${label}\n`)
}

const html = (text) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, text)).replace(/\n(?=<)|(?<=>)\n/g, '')
{
  const tail = {}
  const blocks = {}
  for (const input of ['# a\n\n```ts\nconst a = 1\n```\n\n后续\n', '# a\n\n`跨行\n文本`\n\n$$\nx\n$$\n', '> ~~~\n> a\n> ~~~\n', 'a\n\n|x|\n|---|\n|a|\n']) {
    for (let end = 0; end <= input.length; end++) {
      const part = input.slice(0, end)
      const rendered = prepareStreamingMarkdown(part, true, tail)
      assert.equal(rendered, prepareStreamingMarkdown(part, true))
      assert.deepEqual(splitMarkdownBlocks(rendered, blocks), splitMarkdownBlocks(rendered))
    }
  }
}

const blockHtml = (text) => splitMarkdownBlocks(text).map((b) => html(b.text)).join('')
const texts = (text) => splitMarkdownBlocks(text).map((b) => b.text)
const kbdHtml = (text) =>
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeKbd] }, text)).replace(/\n(?=<)|(?<=>)\n/g, '')
const footnoteHtml = kbdHtml('脚注[^1]。\n\n[^1]: 定义内容。\n')

const { rehypeListMarkers } = await importTestBundle({ entryPoints: ['src/shared/markdown-list-markers.ts'] })
const listHtml = text => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeListMarkers] }, text))
check('有序列表编号是可选文字，保留起始值、连续编号和正文前的空格', () => {
  const list = listHtml('9. **甲**\n1. 乙')
  assert.match(list, /<li data-numbered=""><span class="v3-list-number" aria-hidden="true">9\. <\/span><strong>甲/)
  assert.match(list, />10\. <\/span>乙/)
  assert.match(listHtml('0. 甲\n\n1. 乙'), /<p><span [^>]*>0\. <\/span>甲<\/p>/)
})
check('嵌套序号保持字母和罗马数字，任务项不额外显示编号', () => {
  const list = listHtml('1. 甲\n\n   27. 乙\n\n       4. 丙')
  assert.deepEqual([...list.matchAll(/class="v3-list-number"[^>]*>([^<]+)/g)].map(m => m[1]), ['1. ', 'aa. ', 'iv. '])
  const tasks = listHtml('1. [x] 完成\n2. 正文\n\n- 无序')
  assert.equal(tasks.match(/v3-list-number/g)?.length, 1)
  assert.match(tasks, />2\. <\/span>正文/)
})

const { rehypeImageRows } = await importTestBundle({ entryPoints: ['src/renderer/src/features/session/markdown-image-rows.ts'] })
const rowHtml = text => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeImageRows] }, text)).replace(/<link [^>]*>|\n/g, '').replace(/<img [^>]*alt="([^"]*)"[^>]*>/g, '[$1]')
check('写了宽度、加起来占满一行的图单独成行，前后文字换行', () => {
  assert.equal(rowHtml('如图：![左|48%](a.png) ![右|48%](b.png)\n左：改前，右：改后'), '<p>如图：<br/>[左|48%] [右|48%]<br/>左：改前，右：改后</p>')
  assert.equal(rowHtml('- ![图|100%](a.png)\n  说明\n  - 子项').replace(/<\/?ul>/g, ''), '<li>[图|100%]<br/>说明<li>子项</li></li>')
  assert.equal(rowHtml('![甲|48%](a.png) ![乙|48%](b.png) ![丙|48%](c.png) ![丁|48%](d.png)'), '<p>[甲|48%] [乙|48%] <br/>[丙|48%] [丁|48%]</p>')
  assert.equal(rowHtml('[![图|700](a.png)](https://example.com) 说明'), '<p><a href="https://example.com">[图|700]</a><br/> 说明</p>')
})
check('没占满一行、没写宽度或前后没有文字的图不加换行', () => {
  for (const text of ['图标 ![甲|20](a.png) ![乙|20](b.png) 后面', '![左|48%](a.png) 旁边的说明', '![左|48%](a.png) ![右|48%](b.png)', '![一|33.3%](a.png) ![二|33.3%](b.png) ![三|33.3%](c.png)', '![甲](a.png) ![乙](b.png) 说明', '![甲|100%](a.png)  \n说明'])
    assert.equal(rowHtml(text).split('<br/>').length - 1, text.includes('  \n') ? 1 : 0, text)
})

const answer = [
  '## 结论', '', '可以，按下面三步走：', '', '1. 先确认输入格式', '2. 写分帧函数', '3. 补边界测试', '',
  '```ts', 'export function frame(input: string): string[] {', '', '  return input.split(/\\r?\\n/).filter(Boolean)', '}', '```', '',
  '| 场景 | 处理 |', '| --- | --- |', '| 空行 | 丢弃 |', '', '> 这是引用', '> 第二行', '', '- 要点 **一**', '- 要点 `二`', '', '---', '', '最后一段，含 [链接](https://example.com)。', ''
].join('\n')

check('分块拼接还原原文，偏移正确', () => {
  const blocks = splitMarkdownBlocks(answer)
  assert.equal(blocks.map((b) => b.text).join(''), answer)
  for (const b of blocks) assert.equal(answer.slice(b.offset, b.offset + b.text.length), b.text)
  assert.ok(blocks.length >= 6, `blocks=${blocks.length}`)
})

check('任意前缀下已闭合块与最终分块一致（流式缓存可命中）', () => {
  const final = splitMarkdownBlocks(answer)
  for (let n = 0; n <= answer.length; n++) {
    const part = splitMarkdownBlocks(answer.slice(0, n))
    for (const closed of part.slice(0, -1)) {
      const same = final.find((b) => b.offset === closed.offset)
      assert.ok(same && same.text === closed.text, `prefix ${n} offset ${closed.offset}`)
    }
  }
})

check('顶层围栏只被同类型且足够长的空围栏行关闭', () => {
  const open = '````ts\nconst a = 1\n'
  for (const line of ['```', '~~~~', '````ts', '    ````']) assert.equal(hasUnclosedFence(`${open}${line}\n`), true, line)
  for (const line of ['````', '`````\t', '   ````\r']) assert.equal(hasUnclosedFence(`${open}${line}\n`), false, line)
  assert.equal(hasUnclosedFence('~~~~md\n```\n~~~~'), false)
  assert.equal(hasUnclosedFence('```bad`info\n不是代码'), false)
  assert.equal(hasUnclosedFence('- 列表\n\n    ```js\n    const a = 1'), true)
  assert.equal(hasUnclosedFence('- 列表\n\n    ```js\n    const a = 1\n    ```'), false)
})

check('代码块内的空行不切分', () => {
  const t = '前言\n\n```js\nconst a = 1\n\nconst b = 2\n\n// end\n```\n\n后记\n'
  const blocks = texts(t)
  assert.ok(blocks.some((b) => b.includes('const a = 1') && b.includes('// end')), JSON.stringify(blocks))
})

check('未闭合代码块之后的内容都留在末块', () => {
  const t = '前言\n\n```py\nprint(1)\n\nprint(2)\n\nstill code'
  const blocks = texts(t)
  assert.equal(blocks[blocks.length - 1], '```py\nprint(1)\n\nprint(2)\n\nstill code')
})

check('松散列表与缩进续行不切分', () => {
  const t = '- 第一项\n\n- 第二项\n\n  续行段落\n\n1. 甲\n\n2. 乙\n\n结尾\n'
  const blocks = texts(t)
  assert.ok(blocks[0].includes('第一项') && blocks[0].includes('续行段落') && blocks[0].includes('2. 乙'), JSON.stringify(blocks))
})

check('引用定义不切分，HTML 块切分后渲染不变', () => {
  assert.equal(texts('见 [文档][d]\n\n[d]: https://example.com\n').length, 1)
  const htmlBlock = '<div>\n\n内容\n\n</div>\n'
  assert.equal(blockHtml(htmlBlock), html(htmlBlock))
})

check('未换行的末行不触发切分', () => {
  assert.equal(texts('段一\n\n段二').length, 1)
  assert.equal(texts('段一\n\n段二\n').length, 2)
})

check('行内 <kbd> 渲染成元素，其余原始标签仍是文字', () => {
  const keys = kbdHtml('按 <kbd>Ctrl</kbd>+<kbd>K</kbd> 中断。')
  assert.ok(keys.includes('<kbd>Ctrl</kbd>+<kbd>K</kbd>'), keys)
  assert.ok(!keys.includes('&lt;kbd&gt;'), keys)
  const others = kbdHtml('<b>粗</b> <kbd onclick="alert(1)">Ctrl</kbd> <script>alert(1)</script>')
  assert.ok(others.includes('<kbd>Ctrl</kbd>'), others)
  assert.ok(/<(?:b|script)\b|onclick=/.test(others) === false, others)
  assert.ok(others.includes('&lt;b&gt;') && others.includes('&lt;script&gt;'), others)
})

check('代码内的 <kbd> 保持原文', () => {
  const code = kbdHtml('`<kbd>x</kbd>` 行内\n\n```\n<kbd>y</kbd>\n```\n')
  assert.equal((code.match(/<kbd>/g) ?? []).length, 0, code)
  assert.ok(code.includes('&lt;kbd&gt;x&lt;/kbd&gt;'), code)
  assert.ok(code.includes('&lt;kbd&gt;y&lt;/kbd&gt;'), code)
})

check('未闭合的 <kbd> 不吞后续文字', () => {
  assert.ok(kbdHtml('<kbd>Ctrl 没闭合').includes('&lt;kbd&gt;Ctrl 没闭合'))
  assert.ok(kbdHtml('<kbd></kbd> 空').includes('&lt;kbd&gt;&lt;/kbd&gt;'))
})

check('脚注尾区块保留，标题靠 .sr-only 隐藏且结构不变', () => {
  assert.ok(footnoteHtml.includes('<h2 class="sr-only" id="footnote-label">Footnotes</h2>'), footnoteHtml)
  assert.ok(footnoteHtml.includes('<section data-footnotes="true" class="footnotes">'), footnoteHtml)
  assert.ok(footnoteHtml.includes('data-footnote-backref'), footnoteHtml)
})

check('流式段首未闭合的斜体先补上星号，已闭合或非段首星号不动', () => {
  assert.equal(prepareStreamingMarkdown('*说明文字还在写', true), '*说明文字还在写*')
  assert.equal(prepareStreamingMarkdown('前文\n\n*说明文字还在写  ', true), '前文\n\n*说明文字还在写*')
  assert.equal(prepareStreamingMarkdown('*说明文字*', true), '*说明文字*')
  assert.equal(prepareStreamingMarkdown('* 列表项', true), '* 列表项')
  assert.equal(prepareStreamingMarkdown('*说明文字还在写', false), '*说明文字还在写')
  assert.equal(prepareStreamingMarkdown('先说 *中间', true), '先说 *中间')
})

check('流式行内代码边写边显示，虚拟闭合不改变最终正文', () => {
  for (const delimiter of ['`', '``', '````']) {
    const prefix = `完成 ${delimiter}INCIDENT.md`
    assert.equal(prepareStreamingMarkdown(prefix, true), `${prefix}${delimiter}`)
    assert.equal(prepareStreamingMarkdown(prefix, false), prefix)
    assert.equal(prepareStreamingMarkdown(`${prefix}${delimiter}。`, true), `${prefix}${delimiter}。`)
    assert.ok(html(prepareStreamingMarkdown(`${prefix}${delimiter}`, true)).includes('<code>INCIDENT.md</code>'))
  }
  assert.equal(prepareStreamingMarkdown('完成 `', true), '完成 ')
  assert.equal(prepareStreamingMarkdown('完成 `ok`，以及 `pending', true), '完成 `ok`，以及 `pending`')
  assert.equal(prepareStreamingMarkdown('跨行 `one\ntwo', true), '跨行 `one\ntwo`')
  assert.equal(prepareStreamingMarkdown('旧段 `literal\n\n新段', true), '旧段 `literal\n\n新段')
})

check('流式预处理保留转义、围栏、代码里的反斜杠与不同长度反引号', () => {
  const samples = [String.raw`转义 \`literal`, '`a\\`', '``a`b``', '```js\nconst x = `pending\n', '~~~js\nconst x = `pending\n~~~', '    indented `code', '\tindented `code', '> ```js\n> const x = `pending', '- ```js\n  const x = `pending']
  for (const source of samples) assert.equal(prepareStreamingMarkdown(source, true), source)
  assert.equal(prepareStreamingMarkdown('```js\nconst x = `a`\n```\n\n后文 `pending', true), '```js\nconst x = `a`\n```\n\n后文 `pending`')
  assert.equal(prepareStreamingMarkdown('``a`b', true), '``a`b``')
})

check('流式预处理：没写完的加粗和删除线先补上收尾，已闭合的不动', () => {
  assert.equal(prepareStreamingMarkdown('结果是 **加粗还在写', true), '结果是 **加粗还在写**')
  assert.equal(prepareStreamingMarkdown('结果是 **加粗** 与 **另一', true), '结果是 **加粗** 与 **另一**')
  assert.equal(prepareStreamingMarkdown('结果是 **加粗** 完', true), '结果是 **加粗** 完')
  assert.equal(prepareStreamingMarkdown('结果是 **', true), '结果是')
  assert.equal(prepareStreamingMarkdown('结果是 ~~删除', true), '结果是 ~~删除~~')
  assert.equal(prepareStreamingMarkdown('乘方 2 ** 3 之后', true), '乘方 2 ** 3 之后')
  assert.equal(prepareStreamingMarkdown('代码 `a ** b` 之后', true), '代码 `a ** b` 之后')
  assert.equal(prepareStreamingMarkdown('转义 \\*\\*不是加粗', true), '转义 \\*\\*不是加粗')
  assert.equal(prepareStreamingMarkdown('前文\n\n**加粗还在写', true), '前文\n\n**加粗还在写**')
  assert.equal(prepareStreamingMarkdown('```\n**还在写\n```', true), '```\n**还在写\n```')
  assert.equal(prepareStreamingMarkdown('结果是 **加粗还在写', false), '结果是 **加粗还在写')
})

check('流式预处理：只有行首标记还没内容的末行先不显示', () => {
  for (const marker of ['-', '*', '+', '>', '#', '###', '1', '12.', '3)', '--']) {
    assert.equal(prepareStreamingMarkdown(`前文\n${marker}`, true), '前文\n', marker)
  }
  assert.equal(prepareStreamingMarkdown('前文\n- 内容', true), '前文\n- 内容')
  assert.equal(prepareStreamingMarkdown('前文\n## 标题', true), '前文\n## 标题')
  assert.equal(prepareStreamingMarkdown('前文\n---', true), '前文\n---')
  assert.equal(prepareStreamingMarkdown('前文\n-\n', true), '前文\n-\n')
  assert.equal(prepareStreamingMarkdown('```\n-', true), '```\n-')
})

check('流式预处理：代码围栏开头没换行、结尾没写全时先不显示那一行', () => {
  assert.equal(prepareStreamingMarkdown('先看代码\n\n```', true), '先看代码\n\n')
  assert.equal(prepareStreamingMarkdown('先看代码\n\n```t', true), '先看代码\n\n')
  assert.equal(prepareStreamingMarkdown('先看代码\n\n```ts\nconst a = 1', true), '先看代码\n\n```ts\nconst a = 1')
  assert.equal(prepareStreamingMarkdown('```ts\nconst a = 1\n``', true), '```ts\nconst a = 1\n')
  assert.equal(prepareStreamingMarkdown('```ts\nconst a = 1\n```', true), '```ts\nconst a = 1\n```')
  assert.equal(prepareStreamingMarkdown('~~~sh\nls\n~~', true), '~~~sh\nls\n')
  assert.equal(prepareStreamingMarkdown('````md\n```ts\n```', true), '````md\n```ts\n')
  assert.equal(prepareStreamingMarkdown('````md\n```ts\n````', true), '````md\n```ts\n````')
  assert.equal(prepareStreamingMarkdown('~~~sh', true), '')
})

check('流式预处理：写到一半的链接只留文字，图片整体等写完', () => {
  assert.equal(prepareStreamingMarkdown('详见[官方文档](https://example.com/do', true), '详见官方文档')
  assert.equal(prepareStreamingMarkdown('详见[官方文档](', true), '详见官方文档')
  assert.equal(prepareStreamingMarkdown('看图 ![示例图](fig/pi', true), '看图 ')
  assert.equal(prepareStreamingMarkdown('看图 ![示例图]', true), '看图 ')
  assert.equal(prepareStreamingMarkdown('看图 ![示', true), '看图 ')
  assert.equal(prepareStreamingMarkdown('看图 ![示例图](fig/pic.png)', true), '看图 ![示例图](fig/pic.png)')
  assert.equal(prepareStreamingMarkdown('详见[官方文档](https://example.com)，再看[另一个](http', true), '详见[官方文档](https://example.com)，再看另一个')
  assert.equal(prepareStreamingMarkdown('详见[官方文档](https://example.com)', true), '详见[官方文档](https://example.com)')
  assert.equal(prepareStreamingMarkdown('只有 [方括号](没有', true), '只有 方括号')
  assert.equal(prepareStreamingMarkdown('```js\nconst a = [x](y', true), '```js\nconst a = [x](y')
  assert.equal(prepareStreamingMarkdown('`[x](y` 行内', true), '`[x](y` 行内')
})

check('流式预处理：区分转义后的字面文本与真正的半成品链接或图片', () => {
  const literal = String.raw`写法 \[标签](路径`
  assert.equal(prepareStreamingMarkdown(literal, true), literal)
  assert.equal(prepareStreamingMarkdown(`${literal}；见[文档](路径`, true), `${literal}；见文档`)
  assert.equal(prepareStreamingMarkdown(String.raw`见 \\[文档](路径`, true), String.raw`见 \\文档`)
  assert.equal(prepareStreamingMarkdown(String.raw`看 \![图](路径`, true), String.raw`看 \!图`)
  assert.equal(prepareStreamingMarkdown(String.raw`看 \\![图](路径`, true), String.raw`看 \\`)
})

check('流式预处理：保留链接标签里的转义方括号', () => {
  const link = String.raw`看[甲\[乙\]](docs/draft`
  const image = String.raw`看 ![甲\[乙\]](fig/draft`
  assert.equal(prepareStreamingMarkdown(link, true), String.raw`看甲\[乙\]`)
  assert.equal(prepareStreamingMarkdown(image, true), '看 ')
  assert.equal(prepareStreamingMarkdown(`${link})`, true), `${link})`)
  assert.equal(prepareStreamingMarkdown(`${image})`, true), `${image})`)
  assert.equal(prepareStreamingMarkdown('看 ![标签' + '\\', true), '看 ')
})

check('流式预处理：转义右括号不提前结束链接或图片地址', () => {
  const link = String.raw`看[文档](docs\)draft`
  const image = String.raw`看 ![图](fig\)draft`
  assert.equal(prepareStreamingMarkdown(link, true), '看文档')
  assert.equal(prepareStreamingMarkdown(image, true), '看 ')
  assert.equal(prepareStreamingMarkdown(`${link})`, true), `${link})`)
  assert.equal(prepareStreamingMarkdown(`${image})`, true), `${image})`)
  const closed = String.raw`看[文档](docs\\)`
  assert.equal(prepareStreamingMarkdown(closed, true), closed)
  assert.equal(prepareStreamingMarkdown('看[文档](docs' + '\\', true), '看文档')
})

check('完整 Mermaid 可直接进入渲染，普通代码及未闭合示例仍跟随出字', () => {
  const opener = '```mermaid\n'
  const body = 'flowchart LR\nA --> B\n'
  const diagram = opener + body + '```\n'
  const edge = opener.length
  assert.equal(revealClosedMermaid(diagram + '\n正文', edge), diagram.length)
  assert.equal(revealClosedMermaid(diagram, edge - 1), edge - 1)
  assert.equal(revealClosedMermaid(diagram.trimEnd(), edge), edge)
  assert.equal(revealClosedMermaid(opener + body, edge), edge)
  for (const prefix of ['````md\n\n', '$$\n\n']) {
    assert.equal(revealClosedMermaid(prefix + diagram, prefix.length + edge), prefix.length + edge)
  }
  assert.equal(revealClosedMermaid('```text\n' + body + '```\n', edge), edge)
})

check('仅跳过完整到达且不显示的链接地址和表格分隔行', () => {
  for (const text of ['见 `code` 和[链接](https://example.com) 后文', '[链接](https://example.com']) {
    const edge = text.indexOf('](') + 2
    assert.equal(skipLinkDestination(text, edge), text.includes(')') ? text.indexOf(')', edge) + 1 : edge)
  }
  for (const text of ['```md\n[示例](https://example.com)', '看 ![图](https://example.com)', '`[示例](https://example.com)`', '    [示例](https://example.com)']) {
    const edge = text.indexOf('](') + 2
    assert.equal(skipLinkDestination(text, edge), edge)
  }
  const table = '| a | b |\n| --- | --- |\n| x | y |'
  const edge = table.indexOf('\n') + 1
  assert.equal(skipTableSeparator(table, edge), table.lastIndexOf('\n') + 1)
  assert.equal(skipTableSeparator(table.slice(0, -10), edge), edge)
  assert.equal(skipTableSeparator('```\n\n' + table, edge + 5), edge + 5)
})

check('表头完整后，已到达的数据行文字逐步显示', () => {
  const head = '| 名称 | 说明 |'
  const delimiter = '| --- | --- |'
  assert.equal(prepareStreamingMarkdown('前文\n\n| 名', true), '前文\n\n')
  assert.equal(prepareStreamingMarkdown(`前文\n\n${head}`, true), '前文\n\n')
  assert.equal(prepareStreamingMarkdown(`前文\n\n${head}\n`, true), '前文\n\n')
  assert.equal(prepareStreamingMarkdown(`前文\n\n${head}\n| --- |`, true), '前文\n\n')
  assert.equal(prepareStreamingMarkdown(`${head}\n${delimiter}`, true), `${head}\n${delimiter}`)
  assert.equal(prepareStreamingMarkdown(`${head}\n${delimiter}\n`, true), `${head}\n${delimiter}\n`)
  assert.equal(prepareStreamingMarkdown(`${head}\n${delimiter}\n| a1 | b1 |`, true), `${head}\n${delimiter}\n| a1 | b1 |`)
  for (const row of ['| a2 |', '| a2 | b2']) {
    const prefix = `${head}\n${delimiter}\n| a1 | b1 |\n${row}`
    assert.equal(prepareStreamingMarkdown(prefix, true), prefix)
    assert.match(html(prefix), /<tr><td>a2<\/td><td>.*?<\/td><\/tr>/)
  }
  assert.equal(prepareStreamingMarkdown(`${head}\n${delimiter}\n| a1 | b1 |\n| a2 | b2 |\n`, true), `${head}\n${delimiter}\n| a1 | b1 |\n| a2 | b2 |\n`)
  assert.equal(prepareStreamingMarkdown('| 非表格的竖线开头段落\n\n后文', true), '| 非表格的竖线开头段落\n\n后文')
  assert.equal(prepareStreamingMarkdown('```\n| a | b |\n```', true), '```\n| a | b |\n```')
  assert.equal(prepareStreamingMarkdown('```md\n| a | b |', true), '```md\n| a | b |')
  assert.equal(prepareStreamingMarkdown('| a \\| b | c |\n| --- | --- |\n| 1 \\| 2 | 3 |', true), '| a \\| b | c |\n| --- | --- |\n| 1 \\| 2 | 3 |')
  assert.equal(prepareStreamingMarkdown(`${head}\n${delimiter}\n| a1 | b1 |`, false), `${head}\n${delimiter}\n| a1 | b1 |`)
})

check('表格行里的行内代码生成时不先露出半行再消失', () => {
  const header = '| 场景 | 做法 | 避免 |\n| --- | --- | --- |\n'
  const row = '| 业务规则不满足 | 返回失败 | 抛出 `Error` |'
  for (let length = 1; length < row.length; length++) {
    const rendered = html(prepareStreamingMarkdown(header + row.slice(0, length), true))
    assert.match(rendered, /^<table>[\s\S]*<\/table>$/, `prefix ${length}`)
    if (length > '| 业'.length) assert.ok(rendered.includes('业'), `prefix ${length} keeps the visible cell`)
  }
  assert.equal(prepareStreamingMarkdown(header + row, true), header + row)
  for (let length = 1; length <= 20; length++) {
    const result = prepareStreamingMarkdown('标识符 `' + 'x'.repeat(length), true)
    assert.ok(html(result).includes('<code>' + 'x'.repeat(length) + '</code>'))
  }
})

check('流式预处理：没闭合的块公式先不显示，闭合或在代码里不受影响', () => {
  assert.equal(prepareStreamingMarkdown('公式如下：\n\n$$\n\\int_0^1 x^2', true), '公式如下：')
  assert.equal(prepareStreamingMarkdown('公式如下：\n\n$$\n\\int_0^1 x^2\n$$\n后文', true), '公式如下：\n\n$$\n\\int_0^1 x^2\n$$\n后文')
  assert.equal(prepareStreamingMarkdown('$$x^2$$ 与后文', true), '$$x^2$$ 与后文')
  assert.equal(prepareStreamingMarkdown('命令 `echo $$` 取进程号', true), '命令 `echo $$` 取进程号')
  assert.equal(prepareStreamingMarkdown('```sh\necho $$\n```', true), '```sh\necho $$\n```')
  assert.equal(prepareStreamingMarkdown('价格 $$ 之间', true), '价格 $$ 之间')
  assert.equal(prepareStreamingMarkdown('$$\na\n\nb', true), '')
})

const samples = [
  answer,
  '# 标题\n\n第一段 **粗体** 与 `code`。\n\n第二段\n换行。\n\n```\nplain\n```\n\n~~~bash\nls -la\n~~~\n\n| a | b |\n| - | - |\n| 1 | 2 |\n',
  '### 步骤\n\n- [ ] 待办\n- [x] 完成\n\n> 引用\n\n***\n\n中文段落，含 ~~删除线~~ 与自动链接 https://example.com 。\n',
  Array.from({ length: 6 }, (_, k) => `### 段落 ${k}\n\n流式输出第 ${k} 段：\n\n- 一 ${k}\n- 二 ${k}\n\n\`\`\`js\nconst x${k} = ${k}\n\`\`\`\n`).join('\n')
]
check('常见回答分块渲染与整段渲染 HTML 完全一致', () => {
  for (const s of samples) assert.equal(blockHtml(s), html(s))
})

process.stdout.write(`\n${pass} passed\n`)

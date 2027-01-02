import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  globalThis.window ??= globalThis
  const { mod, YAN_SYNTAX_THEME, fullDocument, createIncrementalDocument, SlicedDocument, finishInSlices } = await compile(null, {
    stdin: { resolveDir: process.cwd(), contents: `
      export * as mod from '@pierre/diffs'
      export { YAN_SYNTAX_THEME, fullDocument, createIncrementalDocument } from './src/renderer/src/lib/shiki-highlight'
      export { SlicedDocument, finishInSlices } from './src/renderer/src/lib/shiki-slices'
    ` },
    tsconfig: 'tsconfig.web.json',
    loader: { '.css': 'empty' },
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' }
  })
  mod.registerCustomTheme('yan-syntax', () => Promise.resolve(YAN_SYNTAX_THEME), 'textmate')
  const langs = ['ts', 'python', 'html', 'markdown', 'bash', 'json']
  const instance = await mod.getSharedHighlighter({ themes: ['yan-syntax'], langs, preferredHighlighter: 'shiki-js' })
  const samples = {
    ts: "import { a } from 'b'\n\n/* 跨行\n   注释 */\nexport const s = `多行\n${a ? 1 : 2}\n模板` as const\n\nclass A<T> extends B {\n  #x = /re\\/gex/g\n}\n",
    python: 'def f(x):\n    """文档\n    字符串"""\n    return f"{x!r}"\n\n\n# 尾注',
    html: '<div>\n<style>\n.a { color: red }\n</style>\n<script>\nconst x = 1\n</script>\n</div>',
    markdown: '# 标题\n\n```js\nlet a = 1\n```\n\n- 列表 **粗**\n',
    bash: 'cat <<EOF\nhello $USER\nEOF\nfor i in 1 2; do echo "$i"; done',
    json: '{\n  "a": [1, 2, null],\n  "b": "c"\n}'
  }
  const doc = (lang) => createIncrementalDocument(mod, instance, lang)
  for (const lang of langs) {
    const sliced = new SlicedDocument(doc(lang), samples[lang])
    let root = null, steps = 0
    while (!root) { root = sliced.run(0, () => 1); steps++ }
    ok(steps === samples[lang].split('\n').length, `${lang}：每次只做一行，随时能停`)
    ok(JSON.stringify(root) === JSON.stringify(fullDocument(mod, instance, samples[lang], lang)), `${lang}：分片结果和整段分词逐字相同`)
  }
  ok(JSON.stringify(new SlicedDocument(doc('ts'), '').run(Infinity)) === JSON.stringify(fullDocument(mod, instance, '', 'ts')), '空代码块也相同')
  const grown = doc('ts')
  ok(grown('const a = 1\r\nlet b').children.length === fullDocument(mod, instance, 'const a = 1\r\nlet b', 'ts').children.length && grown.feed('a\rb') === false, '带回车的代码不走增量')

  const order = []
  await new Promise((finish) => {
    finishInSlices(new SlicedDocument(doc('ts'), samples.ts), (root) => order.push(['a', !!root]))
    const cancel = finishInSlices(new SlicedDocument(doc('ts'), samples.ts), () => order.push(['取消的', true]))
    cancel()
    finishInSlices(new SlicedDocument({ feed: () => false, root: () => null, dispose() {} }, 'x'), (root) => order.push(['坏的', !!root]))
    finishInSlices(new SlicedDocument(doc('json'), samples.json), (root) => { order.push(['b', !!root]); finish() })
  })
  ok(JSON.stringify(order) === JSON.stringify([['a', true], ['坏的', false], ['b', true]]), '后台按先后做完，取消的不回调，一个失败不挡后面的')
})

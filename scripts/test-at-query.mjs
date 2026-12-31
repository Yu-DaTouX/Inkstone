import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await runAtQueryTests(ok, await compile('src/renderer/src/features/composer/at-query.ts', { platform: 'neutral' }))
})

export function runAtQueryTests(ok, atQuery) {
  const { findAtQuery, replaceAtQuery } = atQuery

  const simpleText = '请看 @src/main'
  const simple = findAtQuery(simpleText, simpleText.length)
  ok(simple?.query === 'src/main', '路径补全支持普通斜杠路径')
  ok(simple?.start === 4 && simple?.end === simpleText.length, '范围只覆盖 @ 后面的 token')

  const bare = findAtQuery('@', 1)
  ok(bare?.query === '' && bare?.start === 1 && bare?.end === 1, '裸 @ 也能定位到当前引用')

  const oneChar = findAtQuery('@中', 2)
  ok(oneChar?.query === '中', '单字符前缀也能触发路径查询')

  const email = findAtQuery('联系 dev@example.com', '联系 dev@example.com'.length)
  ok(email === null, '邮箱地址不会误触发文件引用')

  const url = findAtQuery('打开 https://example.com/@docs', '打开 https://example.com/@docs'.length)
  ok(url === null, 'URL 中的 @ 不会误触发文件引用')

  const glued = findAtQuery('看这张@img', '看这张@img'.length)
  ok(glued?.query === 'img', '中文紧贴 @ 时也能触发引用')
  ok(findAtQuery('图片(@im', '图片(@im'.length)?.query === 'im', '括号紧贴 @ 时能触发引用')

  const escaped = findAtQuery('字面量 \\@not-a-file', '字面量 \\@not-a-file'.length)
  ok(escaped === null, '反斜杠转义的 @ 不会触发文件引用')

  const chineseText = '请看 @我的 文件(1).md'
  const chinese = findAtQuery(chineseText, chineseText.length)
  ok(chinese?.query === '我的 文件(1).md', '路径补全支持中文、空格和括号')

  const prose = '@src/a.ts 请看一下这个实现\n下一行'
  ok(findAtQuery(prose, prose.length) === null, '引用后面换行后不再把正文当成路径查询')

  const secondLine = '@src/a.ts 请看一下\n下一行 @src/b'
  ok(findAtQuery(secondLine, secondLine.length)?.query === 'src/b', '只在光标所在行内解析 @ 查询')

  const quotedLines = '@"src/a\nb"'
  ok(findAtQuery(quotedLines, quotedLines.length) === null, '引号路径不跨行')

  const quotedText = '请看 @"src/我的 文件(1).md"'
  const quoted = findAtQuery(quotedText, quotedText.length)
  ok(quoted?.query === 'src/我的 文件(1).md' && quoted.quoted, '带引号的路径会去除包裹引号')

  const singleQuotedText = "请看 @'src/我的 文件(1).md'"
  const singleQuoted = findAtQuery(singleQuotedText, singleQuotedText.length)
  ok(singleQuoted?.query === 'src/我的 文件(1).md' && singleQuoted.quote === "'", '单引号路径保留原始引号类型')


  ok(findAtQuery('`看 @src`', '`看 @src`'.length, { inCode: true }) === null, '行内码里的 @ 不触发文件引用')
  ok(findAtQuery('看 @src', '看 @src'.length, {})?.query === 'src', '默认参数下 @ 触发行为不变')

  for (const text of ['@ssh:devbox ~/app/re', '看 @ssh:devbox /srv/app', '@ssh:devbox/srv/app', '@ssh:web-1.example.com "/srv/my app', '@SSH:DevBox，看看日志', '@inkstone-pc D:\\proj\\sr', '@inkstone-pc 看看磁盘']) {
    ok(findAtQuery(text, text.length) === null, '远程主机后面写的是远端目录或正文，不去本机补全：' + text)
  }
  for (const [text, query] of [['@ssh:dev', 'ssh:dev'], ['@inkstone-p', 'inkstone-p'], ['@inkstone-web/src', 'inkstone-web/src'], ['@ssh:devbox ~/app 对照 @src/ma', 'src/ma']]) {
    ok(findAtQuery(text, text.length)?.query === query, '主机名没写完、同名本机文件夹和后面另起的 @ 照常补全：' + text)
  }

  const secondText = '@one.txt 和 @src/ma'
  const second = findAtQuery(secondText, secondText.length)
  ok(second?.query === 'src/ma', '多处引用时只补全光标所在的最后一处')

  const middle = findAtQuery('@one.txt 和 @src/ma 后面的文字', secondText.length)
  ok(middle?.query === 'src/ma', '光标不在文本末尾时仍按光标位置解析')

  if (second) {
    const replaced = replaceAtQuery('@one.txt 和 @src/ma 后面的文字', second, 'src/main/agent.ts')
    ok(
      replaced.value === '@one.txt 和 @src/main/agent.ts 后面的文字' &&
        replaced.cursor === '@one.txt 和 @src/main/agent.ts'.length,
      '替换保留前后正文并把光标放在候选路径末尾'
    )
  }

  const quotedReplacement = replaceAtQuery(
    quotedText,
    quoted,
    'src/new name.md'
  )
  ok(quotedReplacement.value === '请看 @"src/new name.md"', '带空格的候选路径保持引号')

  if (singleQuoted) {
    const singleReplacement = replaceAtQuery(singleQuotedText, singleQuoted, 'src/new name.md')
    ok(singleReplacement.value === "请看 @'src/new name.md'", '替换时沿用单引号路径')
  }
}

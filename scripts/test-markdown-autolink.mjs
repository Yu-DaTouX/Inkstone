import { runSuite } from './lib/test-suite.mjs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

await runSuite(import.meta.url, async (ok, compile) => {
  const { remarkCjkAutolinkBoundary, splitAutolinkLiteral } = await compile('src/shared/markdown-autolink.ts', { platform: 'neutral' })
  const html = (text) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkCjkAutolinkBoundary] }, text)).trim()

  ok(html('国服：https://df.qq.com/，由腾讯天美工作室群开发') === '<p>国服：<a href="https://df.qq.com/">https://df.qq.com/</a>，由腾讯天美工作室群开发</p>', '全角逗号结束链接，后文留在链接外', html('国服：https://df.qq.com/，由腾讯天美工作室群开发'))
  for (const mark of ['。', '；', '：', '！', '？', '、', '）', '】', '」', '』', '》', '”', '…', '—']) {
    const out = html(`见 https://example.com/a${mark}后文`)
    ok(out === `<p>见 <a href="https://example.com/a">https://example.com/a</a>${mark}后文</p>`, `「${mark}」结束链接`, out)
  }
  ok(html('打开 https://example.com/path.，然后') === '<p>打开 <a href="https://example.com/path">https://example.com/path</a>.，然后</p>', '切开后再去掉结尾的英文标点')
  ok(html('(https://example.com/a_(b))，后') === '<p>(<a href="https://example.com/a_(b)">https://example.com/a_(b)</a>)，后</p>', '成对括号留在链接里，多出的右括号去掉', html('(https://example.com/a_(b))，后'))
  ok(html('www.example.com/x，后文') === '<p><a href="http://www.example.com/x">www.example.com/x</a>，后文</p>', 'www 开头的裸链接同样切开')
  ok(html('两个：https://a.com/x，https://b.com/y。') === '<p>两个：<a href="https://a.com/x">https://a.com/x</a>，<a href="https://b.com/y">https://b.com/y</a>。</p>', '全角标点后面紧跟的第二个链接也认出来', html('两个：https://a.com/x，https://b.com/y。'))
  ok(html('https://zh.wikipedia.org/wiki/砚台 是词条') === '<p><a href="https://zh.wikipedia.org/wiki/%E7%A0%9A%E5%8F%B0">https://zh.wikipedia.org/wiki/砚台</a> 是词条</p>', '路径里的汉字不算结束', html('https://zh.wikipedia.org/wiki/砚台 是词条'))
  ok(html('[官网](https://df.qq.com/，x)') === '<p><a href="https://df.qq.com/%EF%BC%8Cx">官网</a></p>', '写明地址的 Markdown 链接不动', html('[官网](https://df.qq.com/，x)'))
  ok(html('<https://df.qq.com/，x>') === '<p><a href="https://df.qq.com/%EF%BC%8Cx">https://df.qq.com/，x</a></p>', '尖括号自动链接不动', html('<https://df.qq.com/，x>'))
  ok(html('普通 https://example.com/a?b=1&c=2 结尾') === '<p>普通 <a href="https://example.com/a?b=1&amp;c=2">https://example.com/a?b=1&amp;c=2</a> 结尾</p>', '没有全角标点的链接不变')
  ok(html('联系 a@example.com，谢谢') === '<p>联系 <a href="mailto:a@example.com">a@example.com</a>，谢谢</p>', '邮箱链接不受影响')

  const pieces = splitAutolinkLiteral('https://a.com/，')
  ok(pieces.length === 2 && pieces[0].kind === 'link' && pieces[0].url === 'https://a.com/' && pieces[1].text === '，', '纯函数：链接 + 标点')
  ok(JSON.stringify(splitAutolinkLiteral('https://a.com/b')) === JSON.stringify([{ kind: 'link', text: 'https://a.com/b', url: 'https://a.com/b' }]), '纯函数：没有全角标点原样返回')
  ok(splitAutolinkLiteral('https://，x').every((piece) => piece.kind === 'text'), '纯函数：切完没有域名就当文字')
})

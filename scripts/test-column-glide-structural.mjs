import { runSuite } from './lib/test-suite.mjs'
import { parseHTML } from 'linkedom'

await runSuite(import.meta.url, async (ok, compile) => {
  const { structural, glideAllowed } = await compile('src/renderer/src/app/column-glide.ts', { packages: 'external' })
  const { document, window } = parseHTML(`<html><body><div id="chat">
    <div class="v3-stream"><div class="v3-stream-inner">
      <div class="v3-msg assistant"><div class="v3-prose"><p id="para">正文</p></div></div>
    </div></div>
    <div class="v3-composer"><div id="composer-box"><div id="editor">输入</div></div></div>
    <aside class="v3-sessionbar"><ul id="bar-list"><li>会话</li></ul></aside>
  </div></body></html>`)
  globalThis.Element = window.Element
  const at = (selector) => [{ target: document.querySelector(selector) }]
  const inner = document.querySelector('.v3-stream-inner')

  ok(structural(at('.v3-prose')) === false && structural(at('#para')) === false, '流式正文里的增删不算结构变化')
  ok(structural([{ target: document.querySelector('#para').firstChild }]) === false, '文本节点的变化按它所在元素判断')
  ok(structural(at('#editor')) === false, '输入框内部的变化不算结构变化')
  ok(structural(at('#bar-list')) === false, '会话栏内部的变化不算结构变化')
  ok(structural([{ target: inner }]) === true, '新增一轮消息要重新记录位置')
  ok(structural(at('.v3-stream')) === true, '消息流的第一个子元素被替换要重新记录位置')
  ok(structural(at('.v3-composer')) === true, '输入框外层替换要重新记录位置')
  ok(structural(at('#chat')) === true, '聊天区本身增删要重新记录位置')
  ok(structural([...at('#para'), { target: inner }]) === true, '一批里只要有一条结构变化就要重新记录')

  const view = { left: 0, right: 1000 }
  ok(glideAllowed({ left: 300, right: 1100 }, { left: 100, right: 900 }, view, 200) === false, '起点越出可见区右缘（会被裁）不补位移')
  ok(glideAllowed({ left: 0, right: 800 }, { left: 100, right: 900 }, view, -100) === true, '列宽不变、全程在可见区内才补位移')
  ok(glideAllowed({ left: 100, right: 700 }, { left: 100, right: 800 }, view, 0) === false, '列宽变了直接到位')
  ok(glideAllowed({ left: -50, right: 750 }, { left: 100, right: 900 }, view, -150) === false, '起点在可见区左边外（压在侧栏占位上）不补位移')
})

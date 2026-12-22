import { runSuite } from './lib/test-suite.mjs'
import { parseHTML } from 'linkedom'

await runSuite(import.meta.url, async (ok, compile) => {
  const { structural, measureProbe } = await compile('src/renderer/src/app/column-glide.ts', { packages: 'external' })
  const { document, window } = parseHTML(`<html><body><div id="chat">
    <div class="v3-stream"><div class="v3-stream-inner">
      <div class="v3-msg assistant"><div class="v3-prose"><p id="para">正文</p></div></div>
    </div></div>
    <div class="v3-stream"><div id="vlist-empty"></div></div>
    <div class="v3-stream"><div id="vlist-ready"><div><div class="v3-stream-row" id="vlist-row">行</div></div></div></div>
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

  ok(measureProbe(inner) === inner, '非虚拟消息流直接量 .v3-stream-inner')
  ok(measureProbe(document.querySelector('#composer-box')) === document.querySelector('#composer-box'), '输入框直接量外层节点')
  ok(measureProbe(document.querySelector('.v3-sessionbar')) === document.querySelector('.v3-sessionbar'), '会话栏直接量自身')
  ok(measureProbe(document.querySelector('#vlist-empty')) === null, '虚拟列表尚未挂出行时不退回 0 边距外层')
  ok(measureProbe(document.querySelector('#vlist-ready')) === document.querySelector('#vlist-row'), '虚拟列表挂出行后量 .v3-stream-row')
})

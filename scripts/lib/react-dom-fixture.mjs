import React, { act } from 'react'
import { parseHTML } from 'linkedom'
import { installStoreGlobals } from './session-test-fixtures.mjs'

/** 给要挂到 DOM 上点一点的组件用：装好假窗口，返回挂载、按键、查元素的小工具 */
export async function installReactDom(yan = {}) {
  installStoreGlobals()
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element, SVGElement: window.SVGElement, Node: window.Node, CSS: { escape: String }, IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { screen: {}, KeyboardEvent: window.Event, getComputedStyle: () => ({}), matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  window.HTMLElement.prototype.scrollIntoView = () => {}
  // react-dom 加载时就判断浏览器支不支持 input 事件，要等 DOM 就位
  document.oninput = null
  const stub = (own) => new Proxy(own, { get: (target, key) => key in target ? target[key] : String(key).startsWith('on') ? () => () => {} : async () => undefined })
  window.yan = stub(yan)
  const { createRoot } = await import('react-dom/client')
  const all = (selector) => [...document.querySelectorAll(selector)]
  return {
    window,
    stub,
    all,
    testid: (id) => document.querySelector(`[data-testid="${id}"]`),
    mount: async (element) => {
      const root = createRoot(document.getElementById('root'))
      await act(async () => root.render(element))
      return { unmount: () => act(async () => root.unmount()) }
    },
    click: (node) => act(async () => node.click()),
    fire: (node, type, extra = {}) => act(async () => { node.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), extra)) }),
    until: async (test) => { for (let i = 0; i < 50 && !test(); i++) await act(async () => new Promise((done) => setTimeout(done, 10))); return !!test() },
    h: React.createElement
  }
}

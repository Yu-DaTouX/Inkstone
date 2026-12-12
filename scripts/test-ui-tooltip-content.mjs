#!/usr/bin/env node
// 提示气泡：气泡内容包在别的组件里（会话行悬停卡片）时也要挂在气泡根节点下，不能让整个界面报错
import './lib/test-isolate.mjs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

await runSuite(import.meta.url, async (ok, compile) => {
  const { TooltipTrigger, Tooltip, ThreadHoverCardPopup } = await compile(null, {
    stdin: {
      contents: [
        `export { TooltipTrigger, Tooltip } from './src/renderer/src/ui/Tooltip'`,
        `export { ThreadHoverCardPopup } from './src/renderer/src/t3/components/ThreadHoverCard'`
      ].join('\n'),
      resolveDir: ROOT,
      loader: 'ts'
    },
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/server', 'react-aria-components', '@base-ui/react', '@base-ui/react/*']
  })
  const { createElement: h } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const render = (node) => {
    try {
      return { html: renderToStaticMarkup(node) }
    } catch (error) {
      return { error: String(error?.message ?? error) }
    }
  }

  const wrapped = render(h(TooltipTrigger, { defaultOpen: false }, h('button', { type: 'button' }, '行'), h(ThreadHoverCardPopup, null, '卡片')))
  ok(!wrapped.error, '气泡内容包在别的组件里时不报错', wrapped.error)
  ok(wrapped.html?.includes('<button'), '触发元素照常渲染', wrapped.html)

  const direct = render(h(TooltipTrigger, null, h('button', { type: 'button' }, '按钮'), h(Tooltip, null, '提示')))
  ok(!direct.error && direct.html.includes('<button'), '直接写气泡的老写法照常', direct.error)

  const alone = render(h(Tooltip, null, '提示'))
  ok(!alone.error && alone.html === '', '不在触发器里的气泡不渲染、不报错', alone.error ?? alone.html)
})

import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 找出没有被 data-private-text 元素包住的可见文字；sr-only 只给读屏用，截图里看不到
function exposedText(html) {
  const stack = []
  const exposed = []
  for (const [, close, tag, attrs, text] of html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi)) {
    if (text !== undefined) {
      if (!stack.at(-1)?.safe) exposed.push(text)
    } else if (close) {
      while (stack.length > 0 && stack.pop().tag !== tag);
    } else if (!attrs.endsWith('/') && tag !== 'input') {
      stack.push({ tag, safe: !!stack.at(-1)?.safe || /data-private-text|class="sr-only"/.test(attrs) })
    } else if (tag === 'input' && !attrs.includes('data-private-text')) {
      exposed.push(attrs)
    }
  }
  return exposed.join('|')
}

await runSuite(import.meta.url, async (ok, compile) => {
  const m = await importTestBundle({
    stdin: {
      contents: `export * from './src/shared/privacy-capture'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const list = { left: 0, top: 50, width: 260, height: 700 }
  const at = (left, top, width, height, clips = [list]) => ({ rect: { left, top, width, height }, clips })
  const viewport = { width: 1000, height: 800 }
  const boxes = m.detectSidebarRedactions([
    at(16, 60, 200, 24),
    at(16, 100, 320, 24), // 比列表宽，按列表裁掉
    at(16, 20, 200, 24), // 已滚出列表上沿
    at(16, 760, 200, 24), // 已滚出列表下沿
    at(16, 40, 200, 24) // 只露出一半
  ], viewport)
  ok(boxes.length === 3, '遮住列表里看得见的标题，滚出列表的不遮')
  ok(Math.abs(boxes[1].width - 0.244) < 1e-6, '超出列表宽度的标题按列表裁剪')
  ok(Math.abs(boxes[2].y - 50 / 800) < 1e-6 && Math.abs(boxes[2].height - 14 / 800) < 1e-6, '半露的标题只遮露出的部分')
  ok(m.detectSidebarRedactions([at(16, 60, 12, 16)], viewport).length === 1, '很短的标题也遮')

  const mixed = [...boxes, { id: 'm-1', source: 'manual', x: 0.4, y: 0.3, width: 0.2, height: 0.1 }]
  ok(m.activeRedactionBoxes(mixed, true).length === mixed.length, '开启侧边栏打码时返回全部遮罩')
  ok(m.activeRedactionBoxes(mixed, false).length === 1, '关闭侧边栏打码时仅保留手动框选遮罩')

  const paper = m.computeFramedCanvasLayout(1000, 700, { backdrop: 'paper', padding: 36, radius: 16 })
  ok(paper.canvasWidth === 1072 && paper.canvasHeight === 772 && paper.backdropFill === '#F3EFE7', '暖纸背景正确计算留白与圆角')

  const raw = m.computeFramedCanvasLayout(1000, 700, { backdrop: 'transparent', padding: 36, radius: 16 })
  ok(raw.canvasWidth === 1000 && raw.canvasHeight === 700 && raw.backdropFill === null && raw.radius === 0, '无边距模式保持原始尺寸')

  const ui = await compile(null, {
    stdin: {
      contents: [
        `export { I18nProvider } from './src/renderer/src/i18n/index.tsx'`,
        `export { SidebarProjectFolderHeader } from './src/renderer/src/t3/components/sidebar/SidebarProjectFolderHeader'`,
        `export { SidebarThreadRow } from './src/renderer/src/t3/components/sidebar/SidebarThreadRow'`,
        `export { SidebarDraftBlock } from './src/renderer/src/t3/components/sidebar/SidebarDraftBlock'`,
        `export { SidebarSearchContentMatches } from './src/renderer/src/t3/components/sidebar/SidebarThreadHeader'`
      ].join('\n'),
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/server', 'react-aria-components', '@base-ui/react', '@base-ui/react/*']
  })
  const { createElement: h } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const view = {
    threadKey: 'k', title: '机密标题', project: { projectId: 'p', displayName: '机密项目' }, projectDisplayName: '机密项目',
    branch: '机密分支', worktreePath: null, status: null, workingStartedAt: null, timeLabel: '3m', pinned: false, recede: false,
    isUnread: false, isWoke: false, snoozeWakeLabel: null, hasUnsentDraft: false, jumpLabel: null, modelLabel: null, diff: null
  }
  const row = (variant, extra) => h(ui.SidebarThreadRow, { view, variant, ...extra })
  const cases = {
    项目标题: h(ui.SidebarProjectFolderHeader, { projectKey: 'p', displayName: '机密项目', collapsed: false, hiddenCount: 0, dot: null, dotLabel: null, manageable: true, empty: false, newThreadLabel: '新建', menuLabel: '更多' }),
    卡片会话行: row('card'),
    紧凑会话行: row('slim'),
    项目内会话行: row('folder'),
    项目内多行会话行: row('folder-multiline'),
    正在重命名的会话行: row('folder', { renaming: true, renameValue: '机密标题' }),
    草稿行: h(ui.SidebarDraftBlock, { drafts: [{ draftId: 'd', projectDisplayName: '机密项目', preview: '机密草稿', isActive: false }], discardLabel: '丢弃', unsentLabel: '未发送' }),
    内容搜索命中: h(ui.SidebarSearchContentMatches, { query: '片段', matches: [{ path: 'x', id: null, title: '机密标题', snippet: '机密片段内容', updatedAt: 0, archived: false }], currentPath: null, onOpen() {} })
  }
  for (const [name, node] of Object.entries(cases)) {
    const html = renderToStaticMarkup(h(ui.I18nProvider, { lang: 'zh-CN' }, node))
    ok(html.includes('机密') && html.includes('data-private-text') && !/机密|片段内容/.test(exposedText(html)), `${name}的名字都标了打码`, exposedText(html))
  }
})

import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { importTestBundle } from './lib/test-bundle.mjs'

async function loadTs(relativePath) {
  const source = fileURLToPath(new URL(relativePath, import.meta.url))
  return importTestBundle({ entryPoints: [source] })
}

const model = await loadTs('../src/renderer/src/features/artifacts/model.ts')
const mermaid = await loadTs('../src/renderer/src/features/artifacts/mermaid-theme.ts')

{
  assert.equal(model.inlineMaxHeight(1000), 700, 'min(70vh, 720)')
  assert.equal(model.inlineMaxHeight(2000), 720, 'vh 超过 720 时封顶 720')
  assert.equal(model.clampInlineHeight(900, 1000), 700)
  assert.equal(model.clampInlineHeight(400, 1000), 400)
  assert.equal(model.clampInlineHeight(Number.NaN, 1000), model.INLINE_MIN_HEIGHT, '非法高度退回下限')

  assert.equal(model.inlineOverflows(700, 1000), false, '正好到上限不算溢出')
  assert.equal(model.inlineOverflows(702, 1000), true, '超过上限 1px 以上才算溢出')
  assert.equal(model.inlineOverflows(1200, 1000), true)
  assert.equal(model.inlineOverflows(Number.NaN, 1000), false, '未回报自然高度不假装溢出')

  const cap = model.ATTACHED_INLINE_CAP
  assert.equal(model.inlineMaxHeight(2000, cap), cap.px, '消息流 HTML 文件按自己的像素上限封顶')
  assert.equal(model.inlineMaxHeight(600, cap), Math.round(600 * cap.vh), '窗口矮时按自己的窗口比例')
  assert.ok(model.inlineMaxHeight(1000, cap) < model.inlineMaxHeight(1000), 'HTML 文件比小部件矮')
  assert.equal(model.clampInlineHeight(900, 2000, cap), cap.px)
  assert.equal(model.inlineOverflows(cap.px + 2, 2000, cap), true, '超过 HTML 文件上限即溢出')
  assert.equal(model.inlineOverflows(cap.px + 2, 2000), false, '小部件默认上限不变')
}

{
  const viewport = { width: 1280, height: 800 }

  const fallback = model.defaultPipRect(viewport)
  assert.deepEqual(fallback, { x: 904, y: 484, width: 360, height: 300 }, '缺省贴右下角')
  assert.ok(model.clampFrameSize(fallback, model.PIP_SIZE).width === fallback.width)

  const moved = model.moveFrame({ x: 100, y: 100, width: 360, height: 300 }, 5000, 5000, viewport)
  assert.equal(moved.x, viewport.width - 360 - model.PIP_VIEWPORT_MARGIN, '向右拖出后夹回右上边界')
  assert.equal(moved.y, viewport.height - 300 - model.PIP_VIEWPORT_MARGIN, '向下拖出后夹回下边界')

  const back = model.moveFrame({ x: 900, y: 480, width: 360, height: 300 }, -5000, -5000, viewport)
  assert.equal(back.x, model.PIP_VIEWPORT_MARGIN, '向左上拖出后夹回左上边界')

  const resized = model.resizeFrame({ x: 40, y: 40, width: 360, height: 300 }, 5000, 5000, viewport)
  assert.deepEqual(
    { width: resized.width, height: resized.height },
    model.PIP_SIZE.max,
    '缩放不超过 PIP_SIZE 上限'
  )
  const shrunk = model.resizeFrame({ x: 40, y: 40, width: 360, height: 300 }, -5000, -5000, viewport)
  assert.deepEqual(
    { width: shrunk.width, height: shrunk.height },
    model.PIP_SIZE.min,
    '缩放不低于 PIP_SIZE 下限'
  )

  const tiny = model.clampFramePosition({ x: 100, y: 100, width: 720, height: 640 }, { width: 500, height: 400 })
  assert.equal(tiny.x, model.PIP_VIEWPORT_MARGIN)
  assert.equal(tiny.y, model.PIP_VIEWPORT_MARGIN)
}

{
  assert.deepEqual([...model.ARTIFACT_FORMS], ['inline', 'panel', 'fullscreen', 'pip'])
  for (const form of model.ARTIFACT_FORMS) assert.equal(model.isArtifactForm(form), true)
  assert.equal(model.isArtifactForm('hologram'), false)

  const identity = { sessionId: 's1', messageId: 'm1', partIndex: 2 }
  assert.equal(model.identityKey(identity), model.identityKey({ ...identity }), '身份在形态无关处稳定')
}

{
  assert.equal(mermaid.MERMAID_COLOR_TOKENS['--pele-bg'], '--bg')
  assert.equal(mermaid.MERMAID_COLOR_TOKENS['--pele-fg'], '--fg')
  assert.equal(mermaid.MERMAID_COLOR_TOKENS['--pele-surface'], '--surface')
  assert.equal(mermaid.MERMAID_COLOR_TOKENS['--pele-border'], '--line2', '节点描边用细线色，不用强调色')
  assert.equal(mermaid.MERMAID_COLOR_TOKENS['--pele-line'], '--fg3', '连线用 fg3')
  for (let index = 1; index <= 8; index++) {
    assert.equal(mermaid.MERMAID_COLOR_TOKENS[`--pele-series-${index}`], `--data-${index}`, '图表系列色来自 data 令牌')
  }
  assert.equal(mermaid.MERMAID_TEXT_TOKENS['--pele-font'], '--font-ui')

  const style = mermaid.mermaidThemeStyle()
  for (const [name, value] of Object.entries(style)) {
    assert.match(name, /^--pele-/)
    assert.match(value, /^var\(--[a-z0-9-]+\)$/, '主题只引用令牌，深浅随令牌切换：' + value)
  }

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" class="pele" viewBox="0 0 200 50" width="200" height="50" style="max-width:100%;height:auto"></svg>'
  assert.match(mermaid.withMinWidth(svg, 200), /^<svg[^>]* style="min-width:111px;max-width:100%/, '保留 55% 最小宽度，过宽时横向滚动')
  assert.equal(mermaid.withMinWidth(svg, Number.NaN), svg)

  const standalone = mermaid.inlineMermaidTheme(svg, { '--pele-bg': 'rgb(1, 2, 3)', '--pele-font': '"Segoe UI", sans-serif' })
  assert.match(standalone, /style="--pele-bg:rgb\(1, 2, 3\);--pele-font:&quot;Segoe UI&quot;, sans-serif;background-color:rgb\(1, 2, 3\);max-width/, '导出 SVG 内联解析后的主题值')
  assert.equal(mermaid.inlineMermaidTheme(svg, {}), svg)
}

console.log('test-v3-artifact-forms: all checks passed')

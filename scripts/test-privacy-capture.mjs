import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `export * from './src/shared/privacy-capture'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const sidebar = { left: 0, top: 0, width: 260, height: 800 }
  const items = [
    { left: 16, top: 60, width: 200, height: 24 },
    { left: 16, top: 100, width: 320, height: 24 }, // 超出侧边栏宽度会被裁切
    { left: 400, top: 100, width: 100, height: 24 } // 侧边栏外应忽略
  ]
  const boxes = m.detectSidebarRedactions(sidebar, items, { width: 1000, height: 800 })
  ok(boxes.length === 2, '自动识别侧边栏内的标题矩形并忽略栏外元素')
  ok(Math.abs(boxes[1].width - 0.244) < 1e-6, '超出侧边栏右界的标题被裁剪在侧边栏范围内')

  const mixed = [...boxes, { id: 'm-1', source: 'manual', x: 0.4, y: 0.3, width: 0.2, height: 0.1 }]
  ok(m.activeRedactionBoxes(mixed, true).length === 3, '开启侧边栏打码时返回全部遮罩')
  ok(m.activeRedactionBoxes(mixed, false).length === 1, '关闭侧边栏打码时仅保留手动框选遮罩')

  const paper = m.computeFramedCanvasLayout(1000, 700, { backdrop: 'paper', padding: 36, radius: 16 })
  ok(paper.canvasWidth === 1072 && paper.canvasHeight === 772 && paper.backdropFill === '#F3EFE7', '暖纸背景正确计算留白与圆角')

  const raw = m.computeFramedCanvasLayout(1000, 700, { backdrop: 'transparent', padding: 36, radius: 16 })
  ok(raw.canvasWidth === 1000 && raw.canvasHeight === 700 && raw.backdropFill === null && raw.radius === 0, '无边距模式保持原始尺寸')
})

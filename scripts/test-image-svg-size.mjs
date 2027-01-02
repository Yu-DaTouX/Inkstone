import './lib/test-isolate.mjs'
import { installReactDom } from './lib/react-dom-fixture.mjs'
import { RENDERER_DEFINES } from './lib/session-test-fixtures.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 没写尺寸的 SVG：切走再回来时按正文宽占位，不拿浏览器给的缺省宽度（300）缩小
await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const { h, mount, fire } = await installReactDom()
  const { MessageImage, I18nProvider } = await compileInline(`
    export { MessageImage } from './src/renderer/src/features/session/Image'
    export { I18nProvider } from './src/renderer/src/i18n'
  `, { packages: 'external', jsx: 'automatic', define: RENDERER_DEFINES })
  /** 打开一次会话里的图：返回加载前、加载后的样子 */
  const open = async (src, width, height) => {
    const view = await mount(h(I18nProvider, null, h(MessageImage, { src, alt: '图', className: 'v3-md-image' })))
    const img = document.querySelector('.v3-md-image')
    const look = () => ({ ratio: /--img-ratio:\s*([^;]+)/.exec(img.getAttribute('style') ?? '')?.[1]?.trim(), width: /--img-w:\s*([^;]+)/.exec(img.getAttribute('style') ?? '')?.[1]?.trim() })
    const before = look()
    Object.defineProperties(img, { naturalWidth: { configurable: true, value: width }, naturalHeight: { configurable: true, value: height } })
    await fire(img, 'load')
    const after = look()
    await view.unmount()
    return { before, after }
  }

  for (const [name, src, width, height] of [
    ['横图', 'file:///p/a.svg', 300, 135],
    ['竖图', 'file:///p/b.svg?v=2', 38, 150],
    ['内嵌数据', 'data:image/svg+xml,%3Csvg%3E', 150, 150]
  ]) {
    const first = await open(src, width, height)
    const again = await open(src, width, height)
    ok(!first.after.width, `${name}：没写尺寸的 SVG 不把缺省宽度当图宽`)
    ok(!again.before.width && !again.after.width, `${name}：切回来也不缩小`)
    ok(again.before.ratio === `${width} / ${height}`, `${name}：切回来按真实比例占位，不跳`)
  }
  const sized = [await open('file:///p/c.svg', 400, 180), await open('file:///p/c.svg', 400, 180)]
  ok(sized[0].after.width === '400px' && sized[1].before.width === '400px', '写了尺寸的 SVG 仍按自己的宽度')
  const photo = [await open('file:///p/d.png', 300, 150), await open('file:///p/d.png', 300, 150)]
  ok(photo[1].before.width === '300px', '正好 300 宽的照片不受影响')
})

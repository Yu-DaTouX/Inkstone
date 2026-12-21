import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const guard = []
  globalThis.window = { yan: { setHotkeyGuard(paused) { guard.push(paused) } } }
  const layer = await compile('src/renderer/src/lib/modalLayer.ts')
  const palette = Symbol('palette')
  const settings = Symbol('settings')
  const confirm = Symbol('confirm')

  layer.pushModal(palette)
  layer.pushModal(settings)
  ok(layer.modalsAbove(settings) === 0, '设置之前已打开的弹窗压在下面，不算设置上方的嵌套弹窗')
  layer.pushModal(confirm)
  ok(layer.modalsAbove(settings) === 1, '设置之后打开的确认框算作设置上方的嵌套弹窗')
  layer.popModal(confirm)
  ok(layer.modalsAbove(settings) === 0, '确认框关闭后设置恢复清晰')
  layer.popModal(palette)
  ok(layer.modalsAbove(settings) === 0 && layer.isModalOpen(), '下方弹窗关闭不影响设置')
  layer.popModal(settings)
  ok(layer.modalsAbove(settings) === 0 && !layer.isModalOpen(), '未登记的层上方计数为 0')

  layer.pushModal(palette)
  ok(!layer.modalAllowsReopen('commandPalette'), '打开中的面板不放行任何全局快捷键')
  layer.setModalClosing(palette, 'commandPalette')
  ok(layer.isModalOpen() && layer.modalAllowsReopen('commandPalette'), '退场中仍算模态，只放行它自己的重开快捷键')
  ok(!layer.modalAllowsReopen('newSession') && !layer.modalAllowsReopen('stopRun'), '退场中其他全局快捷键仍被挡住')
  layer.pushModal(settings)
  ok(!layer.modalAllowsReopen('commandPalette'), '上面还有别的模态时不放行重开')
  layer.popModal(settings)
  layer.setModalClosing(palette, null)
  ok(!layer.modalAllowsReopen('commandPalette'), '没有重开快捷键的面板退场中一律挡住')
  layer.setModalClosing(palette, false)
  ok(!layer.modalAllowsReopen('commandPalette'), '重新打开后回到普通模态')
  layer.setModalClosing(palette, 'commandPalette')
  layer.popModal(palette)
  ok(!layer.isModalOpen() && !layer.modalAllowsReopen('commandPalette'), '卸载后登记与退场标记一起清掉')

  const sheet = { id: 'sheet' }
  const other = { id: 'other' }
  const inLayer = (layer) => ({ closest: (selector) => (selector.includes('dialog') ? layer : null) })
  ok(!layer.keyYieldsToModal(), '没有模态时页面级按键照常')
  layer.pushModal(palette)
  ok(layer.keyYieldsToModal(), '模态打开时页面级按键（问答数字键、卡片聚焦键）让位')
  layer.setModalClosing(palette, 'commandPalette')
  ok(layer.keyYieldsToModal(inLayer(null), inLayer(null)), '退场期间仍让位（如第二次 Esc 不退出底层全屏）')
  ok(!layer.keyYieldsToModal(inLayer(sheet), inLayer(sheet)), '监听器自己就在对话框里、焦点也在同一层时不让位')
  ok(!layer.keyYieldsToModal(inLayer(sheet), inLayer(null)), '监听器在对话框里、焦点不在任何对话框时不让位')
  ok(layer.keyYieldsToModal(inLayer(sheet), inLayer(other)), '焦点在另一个对话框里时让位')
  layer.popModal(palette)
  ok(!layer.keyYieldsToModal(inLayer(null), inLayer(other)), '模态卸载后恢复')

  const listeners = new Map()
  const inComposer = { closest: (selector) => (selector === '.composer-v3' ? {} : null) }
  const inTerminal = { closest: () => null }
  const doc = {
    activeElement: inTerminal,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type)
  }
  guard.length = 0
  const stop = layer.watchHotkeyFocus(doc)
  ok(guard.at(-1) === true, '焦点不在输入框时让宿主放行 Ctrl+P 和 Shift+Tab')
  doc.activeElement = inComposer
  listeners.get('focusin')()
  ok(guard.at(-1) === false, '焦点回到输入框时恢复换模型、换思考热键')
  layer.pushModal(palette)
  ok(guard.at(-1) === true, '输入框里打开弹窗时仍然放行')
  layer.popModal(palette)
  ok(guard.at(-1) === false, '弹窗关掉后输入框热键恢复')
  doc.activeElement = inTerminal
  listeners.get('focusin')()
  ok(guard.at(-1) === true, '切到终端后放行')
  stop()
  ok(guard.at(-1) === false && listeners.size === 0, '停止监听后回到只按弹窗判断')
})

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { click } from '../lib/review-kit.mjs'

export const meta = { description: '自动 HTML 预览跟随生成，但不切走手动文件或右栏标签' }

export default async function run({ cdp, box, waitFor, check, sleep, shot }) {
  const ev = cdp.evaluate
  const panel = 'window.__yanRightPanel.getState()'
  const current = `${panel}.byKey[${panel}.key]`
  const names = ['one.html', 'two.html', 'three.html', 'four.html', 'five.html']
  for (const name of names) writeFileSync(join(box.project, name), `<!doctype html><p>${name}</p>`)
  writeFileSync(join(box.project, 'manual.txt'), 'Manually opened file')
  await waitFor('!!s.session?.sessionId')
  await waitFor(`${panel}.key === 's:' + s.session.sessionId`)
  await ev('window.__yanStore.getState().setUiScale(1)')
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false })
  await ev(`${panel}.closeAll(); ${panel}.setWidth(720)`)
  const messages = [{ id: 'request', role: 'user', text: 'HTML preview fixture' }]
  const generate = async (name) => {
    messages.push({ id: name, role: 'assistant', text: '', toolCalls: [{ id: `call-${name}`, name: 'write', args: { path: name, content: `<!doctype html><p>${name}</p>` }, status: 'ok' }] })
    await ev(`(() => { const st=window.__yanStore; st.setState({session:{...st.getState().session,isAgentRunning:true},messages:${JSON.stringify(messages)}}) })()`)
    await sleep(450)
  }
  const tab = (name) => `[data-testid="v3-preview-tab-${name}"]`
  const activeTab = (name) => ev(`document.querySelector(${JSON.stringify(tab(name))})?.dataset.active === '1'`)
  await generate(names[0])
  await waitFor(`!!document.querySelector('[data-testid="v3-preview-html"]')`)
  check('空右栏仍自动打开首个成果', await ev(`${current}?.open && ${current}.active === 'files'`))
  await generate(names[1])
  check('没有手动选择时仍跟随下一个成果', await activeTab(names[1]))
  if (!await ev(`document.querySelector('[data-testid="v3-files"]').dataset.tree === '1'`)) {
    await click(cdp, '[data-testid="v3-files-tree-toggle"]')
  }
  await click(cdp, '[data-testid="v3-files-row-manual.txt"]')
  await waitFor(`document.querySelector(${JSON.stringify(tab('manual.txt'))})?.dataset.active === '1'`)
  await generate(names[2])
  check('晚到的 HTML 进入后台标签，仍显示手动文件', await activeTab('manual.txt') && await ev(`!!document.querySelector(${JSON.stringify(tab(names[2]))})`))
  await shot('live-html-keeps-manual-file')
  await ev(`${panel}.open({id:'logs',kind:'logs'})`)
  await generate(names[3])
  check('另一右栏标签打开时不切回文件', await ev(`${current}.active === 'logs'`))
  await ev(`${panel}.activate('files')`)
  await waitFor(`!!document.querySelector(${JSON.stringify(tab(names[3]))})`)
  check('晚到结果仍可从文件面板打开', !await activeTab(names[3]))
  await ev("window.__yanStore.setState({peekedSessionId:'other-view'})")
  await generate(names[4])
  check('浏览另一会话时不把生成结果写到它的预览标签', !await ev(`!!document.querySelector(${JSON.stringify(tab(names[4]))})`))
  await ev('window.__yanStore.setState({peekedSessionId:null})')
  await waitFor(`!!document.querySelector(${JSON.stringify(tab(names[4]))})`)
  check('回到生成会话后，成果可打开且原选择仍在', await activeTab('manual.txt'))
}

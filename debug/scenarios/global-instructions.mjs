export const meta = { description: '全局指令：搜索、编辑、保存并重新读取（隔离目录）' }

export default async function run({ cdp, waitFor, check, runDir }) {
  const ev = expr => cdp.evaluate(expr)
  const id = name => `document.querySelector('[data-testid="global-instructions-${name}"]')`
  const field = id('content')
  const search = `document.querySelector('[data-testid="settings-search"] input, input[data-testid="settings-search"]')`
  const hit = `document.querySelector('[data-testid="settings-hit-caps-global-instructions"]')`
  const read = 'window.yan.capabilities.readGlobalInstructions()'
  await ev(`window.__yanStore.getState().openSettings('appearance')`)
  await waitFor(`!!${search}`)
  await ev(`${search}.focus()`)
  await cdp.call('Input.insertText', { text: 'AGENTS.md' })
  await waitFor(`!!${hit}`)
  await ev(`${hit}.click()`)
  await waitFor(`!!${id('edit')}`)
  await ev(`${id('edit')}.click()`)
  await waitFor(`!!${field}`)
  if (await ev(read) !== null) throw new Error('测试目录已有全局指令，停止写入')
  await ev(`${field}.focus()`)
  await cdp.call('Input.insertText', { text: '请用中文回复' })
  await waitFor(`${field}.value === '请用中文回复'`)
  check('编辑不自动写盘', await ev(read) === null)
  await cdp.shot('global-instructions', runDir)
  await ev(`${id('save')}.click()`)
  await waitFor(`!${field}`)
  await ev(`${id('edit')}.click()`)
  await waitFor(`!!${field}`)
  check('重新打开时保留已保存的指令', await ev(`${field}.value`) === '请用中文回复')
}

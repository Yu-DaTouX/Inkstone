export const meta = { description: '长会话中保留滚出虚拟视口的文字选区，取消选择即释放' }

export default async function run({ cdp, waitFor, check, sleep, shot }) {
  const ev = cdp.evaluate
  const stream = `document.querySelector('.v3-stream')`
  const row = (id) => `document.querySelector('[data-turn-id="a${id}"]')`
  const text = (id) => `Earlier answer number ${id}`
  const messages = Array.from({ length: 90 }, (_, i) => [
    { id: `u${i}`, role: 'user', text: `Question ${i}` },
    { id: `a${i}`, role: 'assistant', text: `${text(i)}\n\n${'A longer paragraph to fill the transcript. '.repeat(6)}` }
  ]).flat()
  const publish = (messages) => ev(`window.__yanStore.setState({messages:${JSON.stringify(messages)}})`)
  await waitFor('!!s.session?.sessionId')
  await publish(messages)
  await waitFor(`!!${row(89)} && !!${stream}.querySelector('.v3-stream-row[data-row]')`)
  await sleep(800)
  const scrollTo = (end) => ev(`(() => { const box=${stream}; box.dispatchEvent(new WheelEvent('wheel',{deltaY:${end ? 1 : -1},bubbles:true})); box.scrollTop=${end ? 'box.scrollHeight' : '0'} })()`)
  await scrollTo(false)
  await sleep(450)
  await scrollTo(false)
  await waitFor(`!!${row(0)} && !!${row(1)}`)
  const selected = await ev(`(() => {
    const seek = (row, text) => { const w=document.createTreeWalker(row, NodeFilter.SHOW_TEXT); while(w.nextNode()) if(w.currentNode.nodeValue.includes(text)) return w.currentNode }
    const start=seek(${row(0)}, ${JSON.stringify(text(0))}); const end=seek(${row(1)}, ${JSON.stringify(text(1))});
    const s=getSelection(); s.setBaseAndExtent(start,0,end,end.length); return s.toString()
  })()`)
  check('选区起止跨两个已挂载回复', selected.startsWith(text(0)) && selected.endsWith(text(1)))
  await sleep(150)
  await scrollTo(true)
  await waitFor(`!!${row(89)} && !${row(2)}`)
  await sleep(350)
  check('滚出视口后选区内容未变，邻近未选中的行仍卸载', await ev('getSelection().toString()') === selected)
  await publish([...messages, { id: 'u90', role: 'user', text: 'Latest question' }, { id: 'a90', role: 'assistant', text: 'Latest response' }])
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 750, deviceScaleFactor: 1, mobile: false })
  await sleep(500)
  check('新增消息和缩窗后仍可复制原选区', await ev('getSelection().toString()') === selected)
  await scrollTo(false)
  await waitFor(`!!${row(0)}`)
  await shot('message-selection-return')
  await scrollTo(true)
  await waitFor(`!!${row(89)}`)
  await ev('getSelection().removeAllRanges()')
  await waitFor(`!${row(0)} && !${row(1)}`)
  check('取消后不再保留旧行', true)
}

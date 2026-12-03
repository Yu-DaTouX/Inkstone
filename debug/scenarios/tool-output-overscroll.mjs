import { click } from '../lib/review-kit.mjs'

export const meta = { description: '长工具输出到达滚动边缘后不带动聊天，短输出仍透传纵向滚轮' }

export default async function run({ cdp, newSession, waitFor, sleep, check }) {
  const ev = (code) => cdp.evaluate(code)
  const q = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  const stream = q('.v3-stream')
  const output = q('[data-testid="v3-step-output"]')
  const process = '[data-testid="v3-process-toggle"]'
  const tool = '[data-tool-call-id="overscroll-tool"]'
  const toggle = '[data-testid="v3-step-output-toggle"]'
  const text = Array.from({ length: 110 }, (_, i) => `fixture output line ${i + 1}`).join('\n')
  const reply = Array.from({ length: 46 }, (_, i) => `后续正文段落 ${i + 1}：聊天外层还有内容可滚动。`).join('\n\n')
  const messages = [
    { id: 'u', role: 'user', text: '检查工具输出的滚动边界' },
    { id: 'process', role: 'assistant', text: '', toolCalls: [{ id: 'overscroll-tool', name: 'bash', args: { command: 'fixture' }, status: 'ok', output: text }] },
    { id: 'answer', role: 'assistant', text: reply }
  ]

  await newSession()
  await ev(`window.__yanStore.getState().patchSettings({ theme:'light', lang:'zh-CN', promptSuggestions:false, workspaceTiles:false })`)
  await ev(`window.__yanStore.setState(s=>({messages:${JSON.stringify(messages)},session:{...s.session,isStreaming:false,isAgentRunning:false},switchLoading:false}))`)
  await waitFor(`!!${stream}`)
  await ev(`(() => { const el=${stream}; el.dispatchEvent(new WheelEvent('wheel',{deltaY:-200,bubbles:true})); el.scrollTop=0 })()`)
  await waitFor(`!!(${q(tool)} || ${q(process)})`)
  if (!await ev(`!!${q(tool)}`)) await click(cdp, process)
  await waitFor(`!!${q(tool)}`)
  if (!await ev(`!!${output}`)) await click(cdp, tool)
  await waitFor(`!!${q(toggle)} && !!${output}`)

  const measure = () => ev(`(() => { const chat=${stream}, tool=${output}; return { chat:chat.scrollTop, tool:tool.scrollTop, chatMax:chat.scrollHeight-chat.clientHeight, toolMax:tool.scrollHeight-tool.clientHeight } })()`)
  const wheel = async (deltaY, start, long) => {
    await ev(`(() => { const el=${output}; el.scrollIntoView({block:'center'}); el.scrollTop=${start === 'bottom' ? 'el.scrollHeight' : 0} })()`)
    await sleep(350)
    const hit = await ev(`(() => {
      const tool=${output}, chat=${stream}, a=tool.getBoundingClientRect(), b=chat.getBoundingClientRect()
      const x=a.x+28, y=(Math.max(a.top,b.top)+Math.min(a.bottom,b.bottom))/2
      return {x,y,ok:tool.contains(document.elementFromPoint(x,y))}
    })()`)
    const before = await measure()
    if (!hit.ok || (long ? before.toolMax < 120 : before.toolMax > 1) || (deltaY < 0 ? before.chat < 20 : before.chatMax - before.chat < 150)) {
      throw new Error(`夹具没有命中或缺少预期滚动空间：${JSON.stringify({hit,before,deltaY,long})}`)
    }
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hit.x, y: hit.y })
    for (let i = 0; i < 3; i++) {
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: hit.x, y: hit.y, deltaX: 0, deltaY })
      await sleep(250)
    }
    await sleep(450)
    const after = await measure()
    return { chat: after.chat - before.chat, tool: after.tool - before.tool }
  }

  const preview = await wheel(136, 'top', false)
  check('无内部滚动空间的短输出不截住聊天滚轮', preview.chat > 20 && Math.abs(preview.tool) < 1, preview)
  await click(cdp, toggle)
  await waitFor(`${output}.scrollHeight > ${output}.clientHeight + 120`)
  const middle = await wheel(136, 'top', true)
  check('长输出内部能滚动，聊天不动', middle.tool > 20 && Math.abs(middle.chat) < 1, middle)
  const bottom = await wheel(136, 'bottom', true)
  check('长输出滚到底后继续向下，聊天不动', Math.abs(bottom.chat) < 1 && Math.abs(bottom.tool) < 1, bottom)
  const top = await wheel(-136, 'top', true)
  check('长输出滚到顶后继续向上，聊天不动', Math.abs(top.chat) < 1 && Math.abs(top.tool) < 1, top)
  await click(cdp, toggle)
  await waitFor(`${output}.scrollHeight <= ${output}.clientHeight + 1`)
  const collapsed = await wheel(136, 'top', false)
  check('收回短预览后恢复聊天滚轮透传', collapsed.chat > 20 && Math.abs(collapsed.tool) < 1, collapsed)
}

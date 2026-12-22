import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { description: '两个有内容的会话互切，恢复阅读位置与贴底状态；隔离合成数据，不调模型' }

export default async function run({ box, cdp, check, sleep, waitFor }) {
  const dir = join(box.sessionsDir, '--switch-scroll--')
  mkdirSync(dir, { recursive: true })
  const ev = code => cdp.evaluate(code)
  const fixture = (id, count) => {
    const file = join(dir, `${id}.jsonl`)
    const timestamp = new Date().toISOString()
    const rows = [{ type: 'session', version: 3, id, cwd: box.project, timestamp }]
    for (let i = 0; i < count * 2; i++) {
      const role = i % 2 ? 'assistant' : 'user'
      const text = `${id} ${i}` + (i % 2 ? '\n\n检查这一项的结果。'.repeat(4 + i % 7) : '')
      rows.push({ type: 'message', id: `${id}-${i}`, parentId: i ? rows.at(-1).id : null, timestamp,
        message: { role, content: [{ type: 'text', text }], timestamp: Date.now(), stopReason: 'stop' } })
    }
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
    return async () => {
      const selector = JSON.stringify('.v3-side [data-session-path=' + JSON.stringify(file) + ']')
      await waitFor(`!!document.querySelector(${selector})`, 5000)
      await ev(`document.querySelector(${selector}).click()`)
      await waitFor(`!s.switchLoading && s.messages.length === ${count * 2}`, 8000)
      await sleep(800)
    }
  }
  const read = () => ev(`(() => {
    const box = document.querySelector('.v3-stream'), y = box.getBoundingClientRect().top
    const row = [...box.querySelectorAll('[data-turn-id]')].find(el => el.getBoundingClientRect().bottom > y)
    return { top: box.scrollTop, gap: box.scrollHeight - box.clientHeight - box.scrollTop, id: row?.dataset.turnId, offset: row?.getBoundingClientRect().top - y }
  })()`)
  const scroll = async () => {
    await ev(`(() => { const el = document.querySelector('.v3-stream'); el.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true })); el.scrollTop *= 0.55 })()`)
    await sleep(60)
    return read()
  }
  const short = fixture('short', 8), long = fixture('long', 80)
  const second = fixture('second', 6)
  await ev('window.__yanStore.getState().refreshSessions()')
  await short()
  const saved = await scroll()
  await second()
  await scroll()
  await sleep(1200)
  // 让冷切换的占位帧持续到浏览器派发内容收缩产生的 scroll。
  await ev(`(() => {
    const store = window.__yanStore
    const path = store.getState().sessions.find(x => x.id === 'short').path
    store.setState({ peekedPath: path, peekedSessionId: 'short', switchLoading: true, messages: [], session: null })
  })()`)
  await sleep(250)
  await short()
  const restored = await read()
  check('加载占位不覆盖原阅读位置', saved.top > 0 && saved.id === restored.id && Math.abs(saved.offset - restored.offset) <= 2, { saved, restored })
  await long()
  await short()
  await long()
  const bottom = await read()
  check('切回长会话保持贴底', bottom.gap <= 2, bottom)
  const before = await scroll()
  await short()
  await long()
  const after = await read()
  check('长会话切回原阅读行', before.top > 0 && before.id === after.id && Math.abs(before.offset - after.offset) <= 2, { before, after })
}

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const meta = { description: '大段历史退出视图后不被渲染闭包和文本摘要继续持有；合成数据，不调用模型' }

export default async function run({ cdp, box, runDir, waitFor, check, sleep, report }) {
  const dir = join(box.sessionsDir, 'history-memory')
  const file = join(dir, 'history-memory.jsonl')
  await mkdir(dir, { recursive: true })
  const lines = [JSON.stringify({ type: 'session', version: 3, id: 'history-memory', cwd: box.project, timestamp: new Date().toISOString() })]
  for (let i = 0; i < 1200; i++) {
    const role = i % 2 ? 'assistant' : 'user'
    const text = role === 'user' ? `合成问题 ${i}` : `history-1200:${i} ` + String.fromCharCode(65 + i % 26).repeat(40960)
    lines.push(JSON.stringify({ type: 'message', id: `memory-${i}`, parentId: i ? `memory-${i - 1}` : null, message: { role, content: [{ type: 'text', text }] } }))
  }
  await writeFile(file, lines.join('\n') + '\n', { flag: 'wx' })
  await cdp.call('Performance.enable')
  await waitFor(`!!s.session && !!document.querySelector('.v3-stream')`, 30000)
  const heap = async () => {
    await sleep(850)
    for (let i = 0; i < 3; i++) await cdp.call('HeapProfiler.collectGarbage')
    const data = await cdp.call('Performance.getMetrics')
    return +(data.result.metrics.find(item => item.name === 'JSHeapUsedSize').value / 1048576).toFixed(2)
  }
  const blank = await heap()
  await cdp.evaluate(`window.yan.peekSession(${JSON.stringify(file)}).then(result => window.__yanStore.setState({messages: result.messages}))`)
  await waitFor(`s.messages.length === 1200 && !!document.querySelector('.v3-msg.assistant[data-turn-id]')`, 30000)
  const loaded = await heap()
  await cdp.evaluate(`window.__yanStore.setState({messages:[]})`)
  await waitFor(`!document.querySelector('.v3-msg.assistant[data-turn-id]')`)
  await cdp.evaluate(`window.__yanStore.setState({messages:[{role:'user',id:'memory-small',text:'下一帧'}]})`)
  await waitFor(`!!document.querySelector('[data-turn-id=memory-small]')`)
  await cdp.evaluate(`window.__yanStore.setState({messages:[]})`)
  await waitFor(`!document.querySelector('[data-turn-id=memory-small]')`)
  const released = await heap()
  report.timings.heap = { blank, loaded, released }
  if (released - blank >= 12) {
    cdp.events.length = 0
    await cdp.call('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
    const chunks = cdp.events.filter(e => e.method === 'HeapProfiler.addHeapSnapshotChunk').map(e => e.params.chunk)
    await writeFile(join(runDir, 'retainers.heapsnapshot'), chunks.join(''), { flag: 'wx' })
  }
  check('大历史占用确实进入渲染堆', loaded - blank > 18, report.timings.heap)
  check('退出视图后 GC 可释放历史，余量小于 12 MiB', released - blank < 12, report.timings.heap)
}

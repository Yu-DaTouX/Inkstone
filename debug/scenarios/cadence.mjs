import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cadenceSampleFromFrames, evaluateMarkdownCadence } from '../../scripts/lib/cadence-metrics.mjs'

export const meta = { description: '复杂 Markdown 出字节奏：逐帧采样真实界面，算 100 ms 窗 CV、积压时最长停顿、Mermaid 出图延迟；CADENCE_REPEAT（默认 3）、CADENCE_TRIGGERS（逗号分隔）' }

const REPEAT = Number(process.env.CADENCE_REPEAT || 3)
const TRIGGERS = (process.env.CADENCE_TRIGGERS || 'MDREAL,MDSHOW CHUNK40 GAP120').split(',').map((s) => s.trim()).filter(Boolean)

const START = `(() => {
  const SKIP = 'svg, button, .katex, .v3-code-head, .v3-visual-pending, .v3-visual-actions'
  const store = window.__yanStore
  const known = new Set(store.getState().messages.map((m) => m.id))
  const rec = window.__cadence = { frames: [], arrivals: [], on: true }
  const reply = () => store.getState().messages.findLast((m) => m.role === 'assistant' && !known.has(m.id))
  const visible = () => {
    const host = reply() && [...document.querySelectorAll('.v3-msg.assistant')].at(-1)
    let text = ''
    for (const prose of host ? host.querySelectorAll('.v3-prose') : []) {
      const walker = document.createTreeWalker(prose, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
        node.nodeType === 1 ? (node.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP) : NodeFilter.FILTER_ACCEPT)
      while (walker.nextNode()) text += walker.currentNode.data
    }
    return { text: text.replace(/\\s+/g, ''), svg: host ? host.querySelectorAll('.v3-mermaid-svg svg').length : 0 }
  }
  let last = -1
  const unsubscribe = store.subscribe(() => {
    const len = reply()?.text?.length ?? 0
    if (len !== last) rec.arrivals.push({ t: performance.now(), len: last = len })
  })
  const tick = () => {
    if (!rec.on) return
    const { text, svg } = visible()
    rec.frames.push({ t: performance.now(), n: text.length, svg })
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  rec.stop = () => {
    rec.on = false
    unsubscribe()
    const { text, svg } = visible()
    rec.frames.push({ t: performance.now(), n: text.length, svg })
    return { frames: rec.frames, arrivals: rec.arrivals, source: reply()?.text ?? '', visible: text }
  }
  return true
})()`

export default async function run({ cdp, check, log, live, newSession, sandboxProject, shot, out, report }) {
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1500, height: 940, deviceScaleFactor: 1, mobile: false })
  const results = []
  for (const trigger of TRIGGERS) {
    for (let round = 1; round <= REPEAT; round++) {
      const name = `${trigger.replace(/\s+/g, '-')}-r${round}`
      await newSession(sandboxProject)
      await cdp.evaluate(START)
      await live(trigger, { settleMs: 1500 })
      const recording = await cdp.evaluate('window.__cadence.stop()')
      writeFileSync(join(out, `${name}.frames.json`), JSON.stringify(recording))
      const sample = cadenceSampleFromFrames(recording)
      const metrics = evaluateMarkdownCadence(sample)
      results.push({ name, metrics, windows: sample.windows, missed: sample.missed })
      check(`${name} 采样有效`, sample.windows.length >= 10 && sample.missed <= recording.visible.length * 0.02 && sample.mermaidRenders.length === sample.fences,
        { 窗: sample.windows.length, 帧: recording.frames.length, 未对上的字: sample.missed, 图: `${sample.mermaidRenders.length}/${sample.fences}` })
      const line = (m) => `CV ${m.cv.toFixed(2)} 停顿 ${Math.round(m.maxGapMs)}ms ${m.pass ? '达标' : '未达标'}`
      log(`${name} 正文 ${line(metrics.prose)}；综合 ${line(metrics.combined)}${metrics.mermaid.count ? `；出图 ${Math.round(metrics.mermaid.maxRenderMs)}ms ${metrics.mermaid.pass ? '达标' : '未达标'}` : ''}`)
    }
    await shot(trigger.split(' ')[0])
  }
  report.cadence = results
}

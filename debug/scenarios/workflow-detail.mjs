import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { description: '工作流详情：假模型跑两阶段 12 次 model()（JSON 结果、1 次鉴权失败、1 次慢调用），截消息流里的运行卡、点标题后的样子、右栏详情与单次调用的输入输出（WD_SHOT_DIR 存图、WD_TAG 前缀）' }

const SCRIPT = `export const meta = {
  name: 'memory-directory-recheck',
  description: '按目录回读记忆证据，核对离线检索结果',
  phases: ['选取目录', '回读证据']
}

const dirs = ['notes', 'journal', 'tasks', 'people', 'topics', 'areas']
phase('选取目录')
const picked = await pipeline(dirs, (dir, i) => model('从记忆目录 ' + dir + ' 里挑出和「离线关键词检索」相关的文件，给出分数和理由。WFSLOW' + (300 + i * 200) + ' WFREPLY<<<' + JSON.stringify({ dir, keep: i % 3 !== 2, score: 40 + i * 9, files: [dir + '/index.md', dir + '/2026-12.md'], reason: '最近 30 天有改动，提到检索' }) + '>>>', {
  label: '选取 ' + dir, model: 'fake/fake-model', retries: 0, system: '只输出 JSON', schema: { type: 'object', required: ['dir', 'keep', 'score'] }
}))
phase('回读证据')
const checked = await pipeline(dirs, (dir, i) => model('回读 ' + dir + ' 的证据，核对第 ' + (i + 1) + ' 轮与第 ' + (i + 2) + ' 轮检索结果是否一致。' + (i === 3 ? ' FAILAUTH' : '') + ' WFSLOW' + (i === 5 ? 6000 : 400) + ' WFREPLY<<<' + JSON.stringify([50 - i, i % 2 === 0, i % 2 ? '离线关键词检索和简短目录' : '离线关键词检索', null]) + '>>>', {
  label: '回读 ' + (i + 1) + '→' + (i + 2), model: 'fake/fake-model', retries: 0, schema: { type: 'array' }
}))
return { picked: picked.filter(Boolean).length, checked: checked.filter(Boolean).length }
`

export default async function run({ cdp, box, waitFor, check, report, sleep, autoApprove, newSession, turn, log, runDir }) {
  const dir = process.env.WD_SHOT_DIR || join(runDir, 'workflow-detail')
  const tag = process.env.WD_TAG || 'wd'
  mkdirSync(dir, { recursive: true })
  const ev = (expression) => cdp.evaluate(expression)
  const runs = () => ev(`window.yan.workflows.list()`)
  const until = async (label, test, timeout = 120000, step = 300) => {
    const end = Date.now() + timeout
    let last
    while (Date.now() < end) {
      last = await test()
      if (last) return last
      await sleep(step)
    }
    throw new Error(`等待超时：${label}`)
  }
  const save = async (name, selector) => {
    let clip
    if (selector) {
      const rect = await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); const z = 1500 / innerWidth; const top = Math.max(0, r.top - 8); return { x: Math.max(0, r.left - 8) * z, y: top * z, width: Math.min(innerWidth, r.width + 16) * z, height: Math.min(r.height + 16, innerHeight - top) * z } })()`)
      if (rect) clip = { ...rect, scale: 1 }
    }
    const res = await cdp.call('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) })
    const file = join(dir, `${tag}-${name}.png`)
    writeFileSync(file, Buffer.from(res.result.data, 'base64'))
    log('shot', file)
  }
  const click = async (selector) => {
    const pos = await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + Math.min(40, r.width / 2)), y: Math.round(r.top + r.height / 2) } })()`)
    if (!pos) return false
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
    await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    return true
  }

  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1500, height: 940, deviceScaleFactor: 1, mobile: false })
  await waitFor('s.conn === "ready"')
  await ev(`window.__yanStore.getState().patchSettings({ lang: 'zh-CN', theme: 'dark' })`)
  await autoApprove()
  await newSession(box.project)
  writeFileSync(join(box.project, 'wf-demo.js'), SCRIPT)
  await turn('WFDEMO 用工作流核对记忆目录')
  const first = await until('工作流出现', async () => (await runs()).find((item) => item.name === 'memory-directory-recheck'), 30000)
  const id = first.id
  report.workflowId = id
  const card = `[data-testid="v3-workflow"][data-run-id="${id}"]`
  await until('运行卡出现', () => ev(`!!document.querySelector('${card}')`), 20000)
  await until('回读阶段开跑', async () => ((await runs()).find((item) => item.id === id)?.models?.done ?? 0) >= 8, 60000, 200)
  await ev(`document.querySelector('${card}')?.scrollIntoView({ block: 'center' })`)
  await sleep(400)
  await save('1-运行中', card)
  if (process.env.WD_LIVE_PANE !== '0') {
    await ev(`document.querySelector('${card} [data-testid="v3-workflow-head"]')?.click()`)
    await sleep(700)
    if (await ev(`!!document.querySelector('[data-testid="v3-workflow-pane"]')`)) await save('1b-右栏运行中')
  }
  const finished = await until('运行结束', async () => {
    const view = (await runs()).find((item) => item.id === id)
    return view.status === 'done' || view.status === 'failed' ? view : null
  }, 120000, 300)
  report.models = finished.models
  check('12 次 model()，完成 11、失败 1', finished.models?.total === 12 && finished.models.done === 11 && finished.models.failed === 1, finished.models)
  await ev('window.__yanRightPanel?.getState().setOpen(false)')
  await sleep(800)
  await ev(`document.querySelector('${card}')?.scrollIntoView({ block: 'center' })`)
  await sleep(400)
  await save('2-已完成', card)
  const probe = await ev(`document.querySelector('${card} [data-testid="v3-workflow-model-probe"]')?.innerText ?? ''`)
  report.probe = probe
  if (!await ev(`!!document.querySelector('[data-testid="v3-workflow-pane"]')`)) {
    await click(`${card} [data-testid="v3-workflow-head"]`)
    await sleep(900)
  }
  await save('3-点标题后', card)
  await save('3-点标题后-全窗')
  const pane = await ev(`!!document.querySelector('[data-testid="v3-workflow-pane"]')`)
  report.paneOpened = pane
  if (!pane) return
  await save('4-右栏详情')
  const failed = await ev(`(() => { const el = document.querySelector('[data-testid="v3-workflow-call"][data-status="failed"]'); return el ? el.dataset.index : null })()`)
  if (failed !== null) {
    await click(`[data-testid="v3-workflow-call"][data-index="${failed}"] [data-testid="v3-workflow-call-head"]`)
    await sleep(800)
    await ev(`document.querySelector('[data-testid="v3-workflow-call"][data-index="${failed}"]')?.scrollIntoView({ block: 'center' })`)
    await sleep(300)
    await save('5-失败调用展开')
    await click(`[data-testid="v3-workflow-call"][data-index="${failed}"] [data-testid="v3-workflow-call-head"]`)
    await sleep(300)
  }
  const doneAt = await ev(`(() => { const all = [...document.querySelectorAll('[data-testid="v3-workflow-call"][data-status="done"]')]; const el = all[all.length - 2]; return el ? el.dataset.index : null })()`)
  if (doneAt !== null) {
    await click(`[data-testid="v3-workflow-call"][data-index="${doneAt}"] [data-testid="v3-workflow-call-head"]`)
    await sleep(800)
    await ev(`document.querySelector('[data-testid="v3-workflow-call"][data-index="${doneAt}"]')?.scrollIntoView({ block: 'center' })`)
    await sleep(300)
    report.io = await ev(`document.querySelector('[data-testid="v3-workflow-call"][data-index="${doneAt}"] [data-testid="v3-workflow-call-io"]')?.innerText ?? ''`)
    check('展开完成的调用能看到输入与输出', /回读/.test(report.io) && /离线关键词检索/.test(report.io), report.io.slice(0, 200))
    await save('6-完成调用展开')
  }
  await ev(`window.__yanStore.getState().patchSettings({ theme: 'light' })`)
  await sleep(700)
  await save('7-右栏详情-浅色')
}

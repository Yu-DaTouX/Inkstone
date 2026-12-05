import { createHash, randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { click } from '../lib/review-kit.mjs'

export const meta = { description: '同一 HTML 成果版本从聊天打开到侧栏，只传一次交互状态，旧消息不追随最新版' }

export default async function run({ cdp, box, state, waitFor, sleep, check, shot }) {
  const ev = cdp.evaluate
  await waitFor('!!s.session?.sessionId')
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1510, height: 940, deviceScaleFactor: 1, mobile: false })
  await ev(`window.__yanStore.getState().patchSettings({lang:'zh-CN', theme:'light'}); window.__yanRightPanel.getState().closeAll()`)
  const sessionId = await state('s.session.sessionId')
  const dir = join(box.dataDir, 'artifacts', `s-${sessionId}`)
  await mkdir(dir, { recursive: true })
  const now = Date.now()
  const versions = await Promise.all([1, 2].map(async (version) => {
    const id = `art-${randomUUID()}`
    const filename = 'counter.html'
    const path = join(dir, `${id}-${filename}`)
    const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:12px;font:16px system-ui;color:#18263a;background:#f3f6fa}button{padding:6px 16px}</style>
<button id="add">加一</button> <output id="count"></output>
<script>
let count = 0;
const draw = () => { document.querySelector('output').textContent = 'V${version} · 计数 ' + count; parent.postMessage({fixture:'artifact-inline',version:${version},count}, '*'); };
document.querySelector('button').onclick = () => { count++; window.inkstoneSaveState(count); draw(); };
addEventListener('inkstone:restore', (event) => { count = event.detail; draw(); });
draw();
</script>`
    await writeFile(path, html)
    return { id, filename, path, sourceId: 'file:counter.html', version, sha256: createHash('sha256').update(html).digest('hex'), kind: 'code', mediaType: 'text/html', previewable: true, inline: true, bytes: Buffer.byteLength(html), createdAt: now + version }
  }))
  const messages = versions.flatMap((artifact) => [
    { id: `ask-${artifact.version}`, role: 'user', text: `显示计数器 v${artifact.version}`, timestamp: now + artifact.version * 10 },
    { id: `answer-${artifact.version}`, role: 'assistant', text: `这是计数器的第 ${artifact.version} 版。`, timestamp: now + artifact.version * 10 + 1, artifacts: [artifact] }
  ])
  await ev(`(() => {
    const samples = new Map();
    addEventListener('message', (e) => { if (e.data?.fixture === 'artifact-inline') samples.set(e.source, e.data); });
    window.__artifactSample = (selector) => samples.get(document.querySelector(selector)?.contentWindow);
    window.__yanStore.setState({messages:${JSON.stringify(messages)}, historyLoading:false, switchLoading:false});
  })()`)
  const card = `[data-artifact-id="${versions[0].id}"]`
  const inline = `${card} iframe`
  const preview = '[data-testid="v3-preview-html"] iframe:not([data-pending])'
  const sample = (selector) => `window.__artifactSample(${JSON.stringify(selector)})`
  const find = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  await ev(`${find(card)}?.scrollIntoView({block:'center'})`)
  await waitFor(`${sample(inline)}?.version === 1`)
  await waitFor(`${find(inline)}?.getBoundingClientRect().height < 100`)
  await sleep(500)
  const rect = await ev(`(() => { const r = ${find(inline)}.getBoundingClientRect(); return { x: r.x + 45, y: r.y + 35 }; })()`)
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...rect })
  await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...rect })
  await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...rect })
  await waitFor(`${sample(inline)}?.count === 1`)
  check('聊天直接运行版本 1，能点 iframe 内的按钮', true)
  await click(cdp, `${card} [data-testid="v3-artifact-open-sidebar"]`)
  await waitFor(`${sample(preview)}?.version === 1 && ${sample(preview)}?.count === 1`)
  check('侧栏打开同一版本，并恢复刚才的计数', true)
  await shot('artifact-inline-same-version')
  await click(cdp, `${card} [data-testid="v3-artifact-open-latest"]`)
  await waitFor(`${sample(preview)}?.version === 2 && ${sample(preview)}?.count === 0`)
  check('最新版不接收旧版状态，旧消息仍为 v1', await ev(`${sample(inline)}?.version === 1`))
  await shot('artifact-inline-latest')
}

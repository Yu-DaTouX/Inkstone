import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const meta = { description: '上下文明细把全局记忆（常驻内容与 memory 工具）单列一行' }

export default async function run({ cdp, waitFor, check, box, live, shot, state }) {
  const ev = cdp.evaluate
  const q = s => `document.querySelector(${JSON.stringify(s)})`
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false })
  await waitFor('s.conn === "ready" && !!s.settings')
  await ev(`window.__yanStore.getState().patchSettings(${JSON.stringify({ lang: 'zh-CN', theme: 'dark' })})`)
  await ev(`window.yan.projectMemory(${JSON.stringify({ action: 'configure', enabled: true })})`)
  const path = join(box.dataDir, 'memory', createHash('sha256').update('inkstone:global-memory:v1').digest('hex') + '.json')
  const book = JSON.parse(await readFile(path, 'utf8'))
  const source = { sessionId: 'seed', cwd: box.project, file: 'seed.jsonl' }
  book.items = [{ id: 'p', version: 1, kind: 'preference', scope: 'global', title: '回复格式', text: '回答时第一行先用「结论：」给出一句话结论，再展开细节。', anchors: [], sessionId: 'seed', entryId: null, pinned: false, updatedAt: Date.now(), source }]
  await writeFile(path, JSON.stringify(book))
  await live('你好')
  await waitFor('(s.stats?.contextSources?.sections ?? []).some(x => x.name === "inkstone_memory")', 15000)
  const tools = await state('(s.stats?.contextSources?.tools ?? []).filter(t => t.name === "memory").map(t => t.declared)')
  check('pi 上报常驻段且 memory 工具已发出', tools.length === 1 && tools[0] === true, tools)

  await ev(`window.__yanRightPanel.getState().setOpen(true); window.__yanRightPanel.getState().open({ id: 'context', kind: 'context' })`)
  await waitFor(`!!${q('[data-testid="v3-wb-ctx-source-globalMemory"]')}`, 15000)
  const pane = await ev(`(() => {
    const parts = [...document.querySelectorAll('[data-testid="v3-wb-ctx-breakdown"] li')].map(li => li.textContent.replace(/\\s+/g, ' ').trim())
    const list = document.querySelector('[data-testid="v3-wb-ctx-source-globalMemory"]')
    return { parts, list: list ? [...list.querySelectorAll('li')].map(li => li.textContent.replace(/\\s+/g, ' ').trim()) : null }
  })()`)
  check('上下文明细单列“全局记忆”一行', pane.parts.some(p => p.startsWith('全局记忆')), pane.parts)
  check('全局记忆条目为常驻内容与 memory 工具', pane.list?.some(t => t.startsWith('常驻内容')) && pane.list?.some(t => t.startsWith('memory')), pane.list)
  check('memory 工具不再重复计入内置工具清单', !(await ev(`[...(${q('[data-testid="v3-wb-ctx-source-builtin"]')}?.querySelectorAll('li') ?? [])].some(li => li.textContent.trim().startsWith('memory'))`)))
  await ev(`${q('[data-testid="v3-wb-ctx-source-globalMemory"]')}.scrollIntoView({ block: 'center' })`)
  await shot('context-memory-sources')
  await ev(`${q('[data-testid="v3-wb-ctx-breakdown"]')}.scrollIntoView({ block: 'start' })`)
  await shot('context-memory-breakdown')
}

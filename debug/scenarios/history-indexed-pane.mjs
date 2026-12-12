import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export const meta = { description: '只读分屏大历史：首批分页、跨进程完整恢复、追加回退与切换归属；合成会话，不调用模型' }

export default async function run({ cdp, box, state, newSession, waitFor, check, fake }) {
  await newSession()
  const live = await state('({ sessionId: s.session.sessionId, path: s.session.sessionFile })')
  const sessionId = randomUUID()
  const dir = join(box.sessionsDir, '--indexed-pane--')
  await mkdir(dir, { recursive: true })
  const path = join(dir, '2026-12-11T00-00-00-000Z_' + sessionId + '.jsonl')
  const line = i => JSON.stringify({
    type: 'message', id: 'e' + i, parentId: i ? 'e' + (i - 1) : null,
    message: { role: i % 2 ? 'assistant' : 'user', timestamp: 1_800_000_000_000 + i,
      content: [{ type: 'text', text: '历史正文-' + i + '。' + (i % 2 ? 'x'.repeat(12288) : '') }] }
  }) + '\n'
  const header = JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd: box.project, timestamp: '2026-12-11T00:00:00Z' })
  await writeFile(path, header + '\n' + Array.from({ length: 240 }, (_, i) => line(i)).join(''), { flag: 'wx' })
  await state('s.refreshSessions()')
  const peek = () => cdp.evaluate(`(async () => {
    const result = await window.yan.peekSession(${JSON.stringify(path)}, { readOnlyPane: 'tail', shareTextBlocks: true })
    return { count: result.messages.length, partial: !!result.partialTail, first: result.messages[0].id, last: result.messages.at(-1).id }
  })()`)
  const cold = await peek()
  check('冷启动无索引时返回完整历史', !cold.partial && cold.count === 240, cold)
  const warm = await peek()
  check('热索引保留末尾 12 回合和原序号', warm.partial && warm.count === 24 && warm.first === 'm216' && warm.last === 'm239', warm)
  const tiles = [{ sessionId, path }, live]
  await cdp.evaluate(`window.__yanSplit.getState().apply({ tiles: ${JSON.stringify(tiles)}, live: 1 })`)
  const pane = `document.querySelector('[data-tile-key="${sessionId}"]')`
  await waitFor(`${pane}?.querySelector('[data-row="239"]')?.textContent.includes('历史正文-239。')`, 10000)
  check('分屏已补齐完整历史，正文可见且不抢前台', (await state('s.session.sessionId')) === live.sessionId)
  await appendFile(path, line(240))
  const changed = await peek()
  check('追加后回退至完整历史', !changed.partial && changed.count === 241 && changed.last === 'm240', changed)
  const rebuilt = await peek()
  check('重建后可读新末条', rebuilt.partial && rebuilt.last === 'm240', rebuilt)
  check('未发起模型请求', fake.requests.length === 0, fake.requests.length)
}

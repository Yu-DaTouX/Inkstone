import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const read = file => readFile('src/renderer/src/t3/' + file, 'utf8')
  const row = await read('shell/SidebarSessionRow.tsx')
  const sidebar = await read('components/Sidebar.tsx')
  const { snooze, drop } = await compileInline(`
    export async function snooze(promise, onAnnounce) {
      const sidebarActions = { snooze: () => promise }, ref = {}, t = k => k
      const run = ${row.slice(row.indexOf('onSnooze={') + 10, row.indexOf('}}\n      onUnsnooze') + 1)}
      await run(42)
    }
    export function drop(result) {
      const props = {onDropOutside: () => result}, draggedKeyRef = {current: 'item'}
      const archiveDropRef = {current: false}, labels = {settled:'archive'}, dragLabel = () => 'item', t = (key, vars) => [key, vars.target]
      ${sidebar.slice(sidebar.indexOf('  const announcements ='), sidebar.indexOf('  const flatLayout ='))}
      const options = {${sidebar.slice(sidebar.indexOf('    onDrop: (point:'), sidebar.indexOf('  const dndSensors ='))}
      options.onDrop({x:0,y:0})
      return announcements.onDragCancel({active:{id:'item'}})
    }
  `)
  assert.deepEqual(drop('archive'), ['sidebar.t3.dnd.dropped', 'archive'])
  assert.deepEqual(drop(true), ['sidebar.t3.dnd.cancelled', undefined])
  const messages = []
  const announce = value => messages.push(value)
  const task = snooze(Promise.resolve(false), announce)
  assert.equal(messages.length, 0)
  await task
  await snooze(Promise.resolve(true), announce)
  assert.deepEqual(messages, ['state.error.snoozeFailed', 'sidebar.t3.snoozed'])
  ok(true, '归档放置不播报取消，休眠等结果再播报')
})

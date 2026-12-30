import './lib/test-isolate.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { tempDir, withEnv, compileInline }) => {
  const project = await tempDir('inkstone-checkpoint-owner-')
  const file = join(project, 'note.txt')
  const { captureCheckpoint, registerCheckpointIpc, createIpcRegistrar, ipcMain } = await compileInline(`
    export { captureCheckpoint } from './src/main/checkpoints'
    export { registerCheckpointIpc } from './src/main/ipc/checkpoint-ipc'
    export { createIpcRegistrar } from './src/main/ipc/registrar'
    export { ipcMain } from 'electron'
  `, { electron: true })
  await writeFile(file, 'original')
  const point = await captureCheckpoint(project, 'first', 'edit note')
  ok(point?.id, '原会话已保存检查点')
  await writeFile(file, 'edited')
  const state = { sessionId: 'first' }
  const agent = { workingDirectory: project, getState: () => state, hasRunningBash: () => false, getPendingUiCount: () => 0 }
  const channels = new Map()
  ipcMain.handle = (key, fn) => channels.set(key, fn)
  const invoke = (name, id) => channels.get('yan:checkpoints:' + name)({}, id)
  const register = () => registerCheckpointIpc(createIpcRegistrar(() => true), { ac: () => agent, runners: () => null })
  await withEnv({ YAN_RESTORED_READONLY: '1' }, async () => {
    register()
    ok((await invoke('list')).some(row => row.id === point.id), '只读恢复能列出自己的检查点')
    const preview = await invoke('preview', point.id)
    ok(preview.ok && preview.changes.some(change => change.path === 'note.txt'), '只读恢复可查看项目改动')
  })

  register()
  state.sessionId = 'continuation'
  state.conversationId = 'first'
  const rollback = async (record, path) => {
    const result = await invoke('restore', record.id)
    ok(result.ok && await readFile(path, 'utf8') === 'original', '续接后仍可回退本目录的检查点')
    const undone = await invoke('undo', result.undoId)
    ok(undone.ok && await readFile(path, 'utf8') === 'edited', '能撤销本次回退')
  }
  await rollback(point, file)
  agent.workingDirectory = await tempDir('inkstone-checkpoint-moved-')
  const moved = join(agent.workingDirectory, 'note.txt')
  await writeFile(moved, 'original')
  const next = await captureCheckpoint(agent.workingDirectory, state.conversationId, 'edit after move')
  await writeFile(moved, 'edited')
  await rollback(next, moved)
  ok(await readFile(file, 'utf8') === 'edited', '新目录的回退不改旧项目')
})

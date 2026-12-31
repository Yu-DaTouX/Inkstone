import './lib/test-isolate.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { tempDir, compileInline }) => {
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
  register()
  const own = await invoke('restore', point.id)
  ok(own.ok && own.undoId, '生成属于原会话的撤销点')
  state.sessionId = 'second'
  ok(!(await invoke('list')).length, '新会话没有自己的检查点')
  const preview = await invoke('preview', own.undoId)
  const undo = await invoke('undo', own.undoId)
  const afterUndo = await readFile(file, 'utf8')
  await writeFile(file, 'second edit')
  const restore = await invoke('restore', point.id)
  const afterRestore = await readFile(file, 'utf8')
  const history = await invoke('list')
  ok(!preview.ok && !preview.changes?.length && !undo.ok && afterUndo === 'original' &&
    !restore.ok && afterRestore === 'second edit' && history.length === 0,
    '切会话后旧预览、回退和撤销均不可用，也不产生新记录',
    JSON.stringify({ preview, undo, afterUndo, restore, afterRestore, history }))
})

import './lib/test-isolate.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { tempDir, compileInline }) => {
  const project = await tempDir('inkstone-checkpoint-owner-')
  const file = join(project, 'note.txt')
  const { captureCheckpoint, registerCheckpointIpc, createIpcRegistrar, ipcMain, SESSIONS_DIR } = await compileInline(`
    export { captureCheckpoint } from './src/main/checkpoints'
    export { registerCheckpointIpc } from './src/main/ipc/checkpoint-ipc'
    export { createIpcRegistrar } from './src/main/ipc/registrar'
    export { SESSIONS_DIR } from './src/main/sessions'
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
  const register = () => registerCheckpointIpc(createIpcRegistrar(() => true), { ac: () => agent, runners: () => null, validateCwd: async (cwd) => ({ ok: true, cwd }) })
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

  const header = JSON.stringify({ type: 'session', version: 3, id: 'first', timestamp: new Date().toISOString(), cwd: project }) + '\n'
  const sessionFile = join(SESSIONS_DIR, 'fixture', 'first.jsonl')
  const outside = join(await tempDir('inkstone-not-sessions-'), 'first.jsonl')
  await mkdir(join(sessionFile, '..'), { recursive: true })
  for (const path of [sessionFile, outside]) await writeFile(path, header)
  const listed = async (view) => (await invoke('list', view)).map((row) => row.id)
  ok((await listed({ sessionId: 'first', sessionFile })).includes(point.id), '切回旧会话、激活的还是另一个时，列的是正在看的那个的存档')
  agent.workingDirectory = await tempDir('inkstone-other-project-')
  ok((await listed({ sessionId: 'first', sessionFile })).includes(point.id), '激活的会话在别的项目里，也按旧会话自己的项目找')
  agent.workingDirectory = project
  ok(!(await listed({ sessionId: 'second', sessionFile })).length, '正在看的就是激活的那个：只列它自己的')
  ok(!(await listed({ sessionId: 'first', sessionFile: outside })).length && !(await listed({ sessionId: 'first' })).length && !(await listed('first')).length, '不是会话目录里的文件、缺参数都不列')
})

import './lib/test-isolate.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { tempDir, withEnv, compileInline }) => {
  const project = await tempDir('inkstone-checkpoint-owner-')
  const file = join(project, 'note.txt')
  const desktop = join(process.env.YAN_DATA_DIR, 'desktop.json')
  await writeFile(desktop, JSON.stringify({ cwd: project, projects: [
    { id: 'fixture', name: 'Fixture', cwd: project, archived: false, createdAt: 1, updatedAt: 1 }
  ] }))
  const other = await tempDir('inkstone-other-project-')
  const api = await compileInline(`
    export { SubagentController } from './src/main/subagents'
    export { registerSessionIpc } from './src/main/ipc/session-ipc'
    export { registerCapabilitiesIpc } from './src/main/ipc/capabilities-ipc'
    export { registerWorkspaceIpc } from './src/main/ipc/workspace-ipc'
    export { registerSubagentsIpc } from './src/main/ipc/subagents-ipc'
    export { getSettings } from './src/main/settings'
    export { captureCheckpoint } from './src/main/checkpoints'
    export { registerCheckpointIpc } from './src/main/ipc/checkpoint-ipc'
    export { createIpcRegistrar } from './src/main/ipc/registrar'
    export { ipcMain } from 'electron'
  `, { electron: true, packages: 'external', plugins: [{ name: 'synthetic-search', setup(builder) {
    builder.onResolve({ filter: /^\.\.\/search\/config$/ }, args => args.importer.endsWith('capabilities-ipc.ts')
      ? { path: 'search', namespace: 'fixture' } : undefined)
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
      let hintDismissed = false
      export const searchApiConfig = async () => ({ hintDismissed })
      export const setSearchHintDismissed = async value => { hintDismissed = value }
      export function clearSearchKey() {}
      export function setSearchKey() {}
    ` }))
  } }] })
  const { captureCheckpoint, registerCheckpointIpc, createIpcRegistrar, ipcMain } = api
  await writeFile(file, 'original')
  const point = await captureCheckpoint(project, 'first', 'edit note')
  ok(point?.id, '原会话已保存检查点')
  await writeFile(file, 'edited')
  const state = { sessionId: 'first' }
  const agent = { workingDirectory: project, getState: () => state, hasRunningBash: () => false, getPendingUiCount: () => 0, refreshTodos: () => [] }
  const channels = new Map()
  ipcMain.handle = (key, fn) => channels.set(key, fn)
  const invoke = (name, id) => channels.get('yan:checkpoints:' + name)({}, id)
  const call = (name, ...args) => channels.get('yan:' + name)({}, ...args)
  await withEnv({ YAN_RESTORED_READONLY: '1' }, async () => {
    const ipc = createIpcRegistrar(() => true)
    const host = { ac: () => agent, runners: () => null, validateCwd: async cwd => ({ ok: true, cwd }) }
    registerCheckpointIpc(ipc, host)
    api.registerSessionIpc(ipc, host)
    api.registerWorkspaceIpc(ipc)
    api.registerCapabilitiesIpc(ipc, { currentAgent: () => agent, registry: () => null })
    let finished = [{ id: 'sub-one', status: 'done' }]
    const service = { get: async () => ({
      list: () => finished, clearFinished: async ids => { finished = finished.filter(run => !ids.includes(run.id)) }
    }) }
    api.registerSubagentsIpc(ipc, { service })
    const stateOfCopy = async () => ({
      title: (await call('manualTitles')).first ?? null,
      visible: (await call('subagents:list')).map(run => run.id),
      dismissed: (await call('search:apiConfig')).hintDismissed,
      directoryChanged: (await api.getSettings()).projects.find(item => item.id === 'fixture')?.cwd === other
    })
    const before = await stateOfCopy()
    const ctrl = new api.SubagentController({ cwd: project, archiveDir: other, onChange() {} })
    let maintenance = 0
    ctrl.recoverInterruptedWorktrees = ctrl.pruneIdleWorktrees = async () => { maintenance++ }
    await ctrl.loadHistory()
    ok(!maintenance, '恢复窗口首次查询子任务不触发工作树恢复或清理')
    const preview = await call('selectSession', { cwd: project, preview: true })
    ok(preview.ok && preview.deferred && !(await call('selectSession', { cwd: project })).ok, '只读预览不启动实例')
    ok((await call('runnerStatuses')).length === 0 && (await call('refreshTodos')).length === 0, '启动查询保留数组契约')
    ok((await call('usageRates')) === null && (await call('setMagpieSync', true)) === 'failed', '外部同步和汇率刷新不写缓存')
    ok((await call('providerQuota', 'fixture')).supported === false, '不刷新或写入配额样本')
    ok((await invoke('undo', point.id)).restored === 0, '拒绝撤销保留数量字段')
    ok(before.title === null && before.visible[0] === 'sub-one' && before.dismissed === false, '只读窗口能查询恢复副本')
    await call('setManualTitle', 'first', 'changed')
    await call('subagents:clear', ['sub-one'])
    await call('search:setApiHintDismissed', true)
    await call('project:changeDirectory', { projectId: 'fixture', expectedCwd: project, cwd: other })
    const after = await stateOfCopy()
    ok((await invoke('list')).some(row => row.id === point.id), '恢复窗口能查看自己的检查点')
    const result = await invoke('restore', point.id)
    const body = await readFile(file, 'utf8')
    ok(body === 'edited' && !result.ok && JSON.stringify(after) === JSON.stringify(before),
      '只读恢复不得改写项目文件或副本状态', JSON.stringify({ body, result, before, after }))
  })
})

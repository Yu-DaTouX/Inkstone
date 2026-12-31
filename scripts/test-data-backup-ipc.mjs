import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = await mkdtemp(join(tmpdir(), 'inkstone-backup-ipc-'))
const { ok: check, count } = createCountingAssertions("✓ ")
try {
  const pi = join(root, 'pi-agent')
  const sessions = join(pi, 'sessions')
  const yan = join(pi, 'yan')
  const backups = join(root, 'backups')
  const recovered = join(root, 'recovered')
  for (const dir of [sessions, yan, backups, recovered]) await mkdir(dir, { recursive: true })
  await writeFile(join(sessions, 'session.jsonl'), '{"type":"session","version":3,"id":"fixture-ipc-test"}\n')
  const mock = { dialogs: [], confirmations: [], selections: [], launches: [], trashed: [], hold: null, limits: undefined }
  globalThis.__backupIpcFixture = mock
  const outfile = join(root, 'ipc.mjs')
  await build({
    entryPoints: ['src/main/ipc/workspace-data-ipc.ts'], outfile, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent',
    plugins: [{ name: 'isolated-ipc', setup(builder) {
      builder.onResolve({ filter: /^(electron|\.\.\/(paths|sessions|settings|data-restore-launch|data-backup))$/ }, (args) => ({ path: args.path, namespace: 'fixture' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents:
        path === 'electron' ? `const fixture=globalThis.__backupIpcFixture; export const app={isPackaged:true,getAppPath:()=>'/fixture'}; export const shell={async trashItem(path){fixture.trashed.push(path)}}; export const dialog={async showOpenDialog(_win,options){fixture.dialogs.push(options);if(fixture.hold)await fixture.hold;return fixture.selections.shift()??{canceled:true,filePaths:[]}},async showMessageBox(_win,options){fixture.confirmations.push(options);return {response:fixture.answer??1}}};`
        : path === '../paths' ? `export const INKSTONE_ROOT=${JSON.stringify(pi)}; export const AUTO_BACKUPS_DIR=${JSON.stringify(join(root, 'auto-backups'))}; export const PI_AGENT_DIR=${JSON.stringify(pi)}; export const YAN_DIR=${JSON.stringify(yan)};`
        : path === '../sessions' ? `export const SESSIONS_DIR=${JSON.stringify(sessions)};`
        : path === '../data-backup' ? `import { createDataBackup as real } from ${JSON.stringify(resolve('src/main/data-backup.ts'))}; export * from ${JSON.stringify(resolve('src/main/data-backup.ts'))}; export const createDataBackup=(parent,sessions,yan,options={})=>real(parent,sessions,yan,{...options,limits:globalThis.__backupIpcFixture.limits});`
        : path === '../settings' ? "export const getSettings=async()=>({lang:'zh-CN'});"
        : 'export const launchRestoredData=async(...args)=>{globalThis.__backupIpcFixture.launches.push(args)};',
        resolveDir: process.cwd()
      }))
    }}]
  })
  const { registerWorkspaceDataIpc } = await import(pathToFileURL(outfile).href)
  const handlers = new Map()
  registerWorkspaceDataIpc({ handle(channel, fn) { handlers.set(channel, fn) } }, () => ({}))
  const handler = handlers.get('yan:backup')
  check(handler && handlers.has('yan:backup:incomplete') && handlers.has('yan:backup:incompleteTrash'), '备份与未完成恢复清单的通道都已注册')
  const choose = (path) => mock.selections.push({ canceled: false, filePaths: [path] })
  check(!(await handler('open-restored')).ok && mock.launches.length === 0, '未恢复前不能打开任意数据目录')
  check((await handler('unexpected')).cancelled && mock.dialogs.length === 0, '拒绝非法备份动作')
  choose(backups)
  const backup = await handler('create')
  check(backup.ok, '创建备份通过既有 IPC')
  choose(backup.summary.path)
  check((await handler('verify')).ok && mock.confirmations.length === 0, '校验不要求恢复、不写入当前数据')
  choose(backup.summary.path)
  const cancelled = await handler('restore')
  check(cancelled.cancelled && mock.confirmations[0].defaultId === 1 && mock.launches.length === 0, '恢复确认默认取消，取消不会启动新窗口')
  mock.answer = 0
  choose(backup.summary.path)
  choose(recovered)
  const restored = await handler('restore')
  check(restored.ok && restored.summary.path.startsWith(recovered) && mock.launches.length === 0, '恢复到新目录后不会自动启动或重启应用')
  check((await readFile(join(sessions, 'session.jsonl'), 'utf8')).includes('fixture-ipc-test'), '当前会话仍留在原位置')
  check((await handler('open-restored')).ok && mock.launches.length === 1 && mock.launches[0][0] === restored.summary.path, '只有明确点击打开才启动本次恢复目录')
  mkdirSync(join(yan, 'attachments'), { recursive: true })
  for (const name of ['1.png', '2.png']) await writeFile(join(yan, 'attachments', name), 'image')
  mock.limits = { maxFiles: 2 }
  mock.answer = 1
  const before = mock.confirmations.length
  const dirsBefore = (await readdir(backups)).length
  choose(backups)
  const declined = await handler('create')
  const prompt = mock.confirmations[before]
  check(declined.cancelled && prompt && /附件/.test(prompt.detail) && /将跳过/.test(prompt.detail) && prompt.defaultId === 1, '备份超限时先告诉用户哪些部分太大，默认选「取消」')
  check((await readdir(backups)).length === dirsBefore, '取消后不留新备份')
  mock.answer = 0
  choose(backups)
  const skipped = await handler('create')
  check(skipped.ok && skipped.summary.skipped?.[0]?.part === 'attachments' && skipped.summary.skipped[0].files === 2, '用户同意后跳过超限部分继续备份，并在结果里写明')
  mock.limits = undefined
  await writeFile(join(yan, 'desktop.json'), '{broken json')
  choose(backups)
  const broken = await handler('create')
  mock.answer = 0
  choose(broken.summary.path)
  choose(recovered)
  const failedRestore = await handler('restore')
  check(!failedRestore.ok && /Incomplete restore retained/.test(failedRestore.error), '恢复中途失败时返回错误并说明保留了半成品目录')
  const incomplete = await handlers.get('yan:backup:incomplete')()
  check(incomplete.length === 1 && incomplete[0].error && incomplete[0].bytes >= 0 && failedRestore.error.includes(incomplete[0].path), '半成品目录出现在未完成清单里，带原因和大小')
  const refused = await handlers.get('yan:backup:incompleteTrash')(backups)
  check(!refused.ok && mock.trashed.length === 0, '清单之外的目录拒绝移到回收站')
  const trashedOk = await handlers.get('yan:backup:incompleteTrash')(incomplete[0].path)
  check(trashedOk.ok && mock.trashed.join() === incomplete[0].path && (await handlers.get('yan:backup:incomplete')()).length === 0, '用户点击后才把半成品目录移到回收站')
  let release
  mock.hold = new Promise((resolve) => { release = resolve })
  const running = handler('verify')
  check(!(await handler('create')).ok, '同一窗口的备份与恢复操作互斥')
  release()
  await running
  mock.hold = null
  check((await handler('verify')).cancelled, '取消后恢复操作锁会释放')

  // 测试应用备份（F-05）：安排切换失败或重启被取消时，清理本次刚还原出来的目录；删不掉时报错带路径且保留未完成记录
  {
    const applyRoot = join(root, 'apply-case')
    const applyPi = join(applyRoot, 'Inkstone')
    const applySessions = join(applyPi, 'sessions')
    const applyYan = join(applyPi, 'yan')
    await mkdir(applySessions, { recursive: true })
    await mkdir(applyYan, { recursive: true })
    await writeFile(join(applySessions, 's.jsonl'), '{"type":"session","version":3,"id":"apply-test"}\n')
    const siblingKeep = join(applyRoot, 'sibling-do-not-delete')
    await mkdir(siblingKeep, { recursive: true })
    await writeFile(join(siblingKeep, 'keep.txt'), 'safe')

    const applyMock = {
      answer: 0,
      scheduleResult: { ok: false, error: 'schedule boom' },
      cancelledMoves: 0,
      relaunchAction: 'cancelled',
      failRm: false,
      overrideAppliedPath: null
    }
    globalThis.__backupApplyFixture = applyMock
    const applyOutfile = join(root, 'ipc-apply.mjs')
    await build({
      entryPoints: ['src/main/ipc/workspace-data-ipc.ts'],
      outfile: applyOutfile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      logLevel: 'silent',
      plugins: [{
        name: 'isolated-apply-ipc',
        setup(builder) {
          builder.onResolve({ filter: /^(electron|\.\.\/(paths|sessions|settings|data-restore-launch|storage-move|data-restore))$/ }, (args) => ({ path: args.path, namespace: 'apply-fixture' }))
          builder.onResolve({ filter: /^node:fs\/promises$/ }, (args) => (
            args.importer.endsWith('workspace-data-ipc.ts')
              ? { path: 'fsp-wrapper', namespace: 'apply-fixture' }
              : null
          ))
          builder.onLoad({ filter: /.*/, namespace: 'apply-fixture' }, ({ path }) => ({
            contents:
              path === 'electron'
                ? `const f=globalThis.__backupApplyFixture; export const app={isPackaged:true,getAppPath:()=>'/fixture',getPath:()=>${JSON.stringify(applyRoot)}}; export const shell={async trashItem(){}}; export const dialog={async showOpenDialog(){return {canceled:true,filePaths:[]}},async showMessageBox(){return {response:f.answer}}};`
                : path === '../paths'
                ? `export const INKSTONE_ROOT=${JSON.stringify(applyPi)}; export const AUTO_BACKUPS_DIR=${JSON.stringify(join(applyRoot, 'auto'))}; export const PI_AGENT_DIR=${JSON.stringify(applyPi)}; export const YAN_DIR=${JSON.stringify(applyYan)};`
                : path === '../sessions'
                ? `export const SESSIONS_DIR=${JSON.stringify(applySessions)};`
                : path === '../settings'
                ? "export const getSettings=async()=>({lang:'zh-CN'});"
                : path === '../data-restore-launch'
                ? 'export const launchRestoredData=async()=>{};'
                : path === '../storage-move'
                ? `const f=globalThis.__backupApplyFixture; export const storageMovable=()=>true; export const storageSize=async()=>123; export const storageInfo=()=>({pendingTarget:f.pendingTarget}); export const scheduleStorageMove=async target=>{if(f.scheduleResult instanceof Error) throw f.scheduleResult; if(f.scheduleResult.ok) f.pendingTarget=target; return f.scheduleResult}; export const cancelStorageMove=()=>{f.cancelledMoves++; f.pendingTarget=null};`
                : path === '../data-restore'
                ? `import { restoreDataBackup as real } from ${JSON.stringify(resolve('src/main/data-restore.ts'))}; export async function restoreDataBackup(...args){ const res = await real(...args); if (globalThis.__backupApplyFixture.overrideAppliedPath) return { ...res, path: globalThis.__backupApplyFixture.overrideAppliedPath }; return res; }`
                : `import * as realFsp from 'node:fs/promises'; export * from 'node:fs/promises'; export async function rm(target, opts){ if (globalThis.__backupApplyFixture.failRm) throw new Error('EBUSY locked'); return realFsp.rm(target, opts); }`,
            resolveDir: process.cwd()
          }))
        }
      }]
    })
    const { registerWorkspaceDataIpc: registerApply } = await import(pathToFileURL(applyOutfile).href)
    const applyHandlers = new Map()
    registerApply(
      { handle(ch, fn) { applyHandlers.set(ch, fn) } },
      () => ({}),
      () => {
        if (applyMock.replaceTarget) applyMock.pendingTarget = applyMock.replaceTarget
        if (applyMock.relaunchAction instanceof Error) throw applyMock.relaunchAction
        return Promise.resolve({ action: applyMock.relaunchAction })
      }
    )
    const runApply = () => applyHandlers.get('yan:backup')('apply', { sourcePath: backup.summary.path })
    const listAppliedDirs = async () => (await readdir(applyRoot)).filter((name) => name.startsWith('Inkstone-'))

    // 1. scheduleStorageMove 失败时应删除刚还原出的目录且不留未完成记录
    applyMock.scheduleResult = { ok: false, error: 'schedule boom' }
    const failSchedule = await runApply()
    check(!failSchedule.ok && failSchedule.error.includes('schedule boom'), '安排切换失败返回原错误')
    check((await listAppliedDirs()).length === 0, '安排切换失败后本次刚还原的目录被删除')
    check((await applyHandlers.get('yan:backup:incomplete')()).length === 0, '目录已删除时不留未完成记录')

    // 控制目录写入前失败，仍有另一操作成功预约的切换。
    applyMock.pendingTarget = siblingKeep
    applyMock.scheduleResult = Object.assign(new Error('control directory unavailable'), { code: 'EIO' })
    const rejected = await runApply()
    check(!rejected.ok && rejected.error.includes('control directory unavailable') && !(await listAppliedDirs()).length,
      '预约抛错时保留原错误并清理本次副本')
    check(applyMock.pendingTarget === siblingKeep, '未成功预约的恢复不能全局撤销已有的存储切换')

    // 2. 重启被取消时应取消切换并删除刚还原出的目录
    applyMock.scheduleResult = { ok: true }
    applyMock.relaunchAction = 'cancelled'
    const beforeCancels = applyMock.cancelledMoves
    const failRelaunch = await runApply()
    check(!failRelaunch.ok && applyMock.cancelledMoves === beforeCancels + 1, '重启被取消时撤销待切换')
    check((await listAppliedDirs()).length === 0, '重启被取消后本次刚还原的目录被删除')
    check((await applyHandlers.get('yan:backup:incomplete')()).length === 0, '重启取消且清理成功后不留未完成记录')

    applyMock.replaceTarget = siblingKeep
    for (const action of ['cancelled', new Error('relaunch failed')]) {
      applyMock.relaunchAction = action
      const result = await runApply()
      check(!result.ok && applyMock.pendingTarget === siblingKeep && !(await listAppliedDirs()).length, '等待重启时被替换的预约不可撤销')
    }
    applyMock.replaceTarget = null
    const own = await runApply()
    check(!own.ok && own.error.includes('relaunch failed') && !applyMock.pendingTarget, '重启抛错时撤销本次预约')
    applyMock.relaunchAction = 'cancelled'

    // 3. 删除前核对路径，不删别的目录
    applyMock.overrideAppliedPath = siblingKeep
    const mismatched = await runApply()
    applyMock.overrideAppliedPath = null
    check(!mismatched.ok && mismatched.error.includes(siblingKeep), '路径与本次创建不一致时拒绝删除并在错误中标出路径')
    check((await readFile(join(siblingKeep, 'keep.txt'), 'utf8')) === 'safe', '核对失败不会误删其他目录')
    // 清理本次未删除的真实创建目录以便后续断言干净
    for (const dir of await listAppliedDirs()) await rm(join(applyRoot, dir), { recursive: true, force: true })

    // 4. 删不掉时把路径写进返回的错误里并保留未完成记录
    applyMock.failRm = true
    const undeletable = await runApply()
    applyMock.failRm = false
    const leftoverDirs = await listAppliedDirs()
    check(leftoverDirs.length === 1, '模拟删除失败时残留目录仍在磁盘')
    const leftoverPath = join(applyRoot, leftoverDirs[0])
    check(!undeletable.ok && undeletable.error.includes(leftoverPath), '删不掉时返回的错误里包含残留目录路径', undeletable.error)
    const remainingIncomplete = await applyHandlers.get('yan:backup:incomplete')()
    check(remainingIncomplete.some((item) => item.path.toLowerCase() === leftoverPath.toLowerCase()), '删不掉时保留未完成恢复记录')

    delete globalThis.__backupApplyFixture
  }
  console.log(`\n${count()} passed`)
} finally {
  delete globalThis.__backupIpcFixture
  await rm(root, { recursive: true, force: true })
}

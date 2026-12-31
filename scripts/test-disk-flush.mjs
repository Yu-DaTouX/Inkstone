#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { countedRpcFactory, pollFor } from './lib/subagent-test-fixtures.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'yan-disk-flush-'))
process.env.YAN_DATA_DIR = join(root, 'data')
process.env.YAN_PI_DIR = join(root, 'pi')
process.env.YAN_ATTACHMENTS_DIR = join(root, 'attachments')

let checks = 0
const check = (condition, message, extra) => {
  assert.ok(condition, extra === undefined ? message : `${message}（${extra}）`)
  checks += 1
  console.log(`✓ ${message}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

const outfile = join(process.cwd(), 'out', 'test', 'disk-flush.mjs')
await mkdir(dirname(outfile), { recursive: true })
const { DiskFlusher, diskFlush, syncFile, writesSession, AgentController, SubagentController, SubagentHistory, pruneSubagentArchive, shutdown, prepareUpdateAfterWriters, patchSettings, updateSettings, ProjectMemory, CandidateStore, rememberSession, saveQueue, loadQueue, QUEUE_RECOVERY_DIR } = await importTestOutput({
  stdin: {
    contents: `
      export { DiskFlusher, diskFlush, syncFile, writesSession } from './src/main/disk-flush'
      export * as shutdown from './src/main/shutdown'
      export { prepareUpdateAfterWriters } from './src/main/shutdown-update'
      export { patchSettings, updateSettings } from './src/main/settings'
      export { ProjectMemory } from './src/main/memory/project-memory'
      export { CandidateStore } from './src/main/memory/memory-candidates'
      export { rememberSession } from './src/main/session-layout'
      export { saveQueue, loadQueue, QUEUE_RECOVERY_DIR } from './src/main/queue-persistence'
      export { AgentController } from './src/main/agent'
      export { SubagentController } from './src/main/subagents'
      export { SubagentHistory } from './src/main/subagent-history'
      export { pruneSubagentArchive } from './src/main/subagent-prune'
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  outfile,
  external: ['@modelcontextprotocol/*'],
  plugins: [
    testModulePlugin('disk-flush-electron', {
      namespace: 'disk-flush-electron',
      imports: [[/^electron$/, 'electron']],
      load: () => ({
        contents: `
          export class BrowserWindow {}
          export const session = { fromPartition() { throw new Error('not available') } }
          export const app = { getLocale: () => 'zh-CN', getPath: () => process.env.YAN_DATA_DIR, getVersion: () => '0.0.0', isPackaged: false }
          export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => true, resize: () => ({}) }) }
          export const safeStorage = { isEncryptionAvailable: () => false }
        `,
        loader: 'js'
      })
    })
  ],
  logLevel: 'silent'
})

console.log('\n--- 刷盘节流 ---')
{
  const synced = []
  const flusher = new DiskFlusher({ delayMs: 60, sync: async (file) => { synced.push(file) } })
  flusher.touch(undefined)
  for (let i = 0; i < 20; i += 1) flusher.touch('a')
  flusher.touch('b')
  check(synced.length === 0, 'touch 不立即刷盘')
  check(await pollFor(() => synced.length === 2, 2000) && synced.join() === 'a,b', '同一批里每个文件只刷一次', synced.join())
  await wait(150)
  check(synced.length === 2, '没有新写入就不再刷')
}
{
  const synced = []
  const flusher = new DiskFlusher({ delayMs: 60, sync: async (file) => { synced.push(file) } })
  const writer = setInterval(() => flusher.touch('busy'), 10)
  await wait(600)
  clearInterval(writer)
  check(synced.length >= 2, '持续写入时照样按上限刷，不会一直推迟', synced.length)
}
{
  let active = 0
  let peak = 0
  const synced = []
  let release
  const gate = new Promise((done) => { release = done })
  const flusher = new DiskFlusher({
    delayMs: 5,
    sync: async (file) => {
      active += 1
      peak = Math.max(peak, active)
      if (!synced.length) await gate
      synced.push(file)
      active -= 1
    }
  })
  flusher.touch('a')
  flusher.touch('b')
  await wait(60)
  flusher.touch('a')
  release()
  check(await pollFor(() => synced.length === 3, 2000) && synced.join() === 'a,b,a', '刷盘途中的新写入会再刷一次', synced.join())
  check(peak === 1, '逐个刷，不并行', peak)
}
{
  const errors = []
  const synced = []
  const flusher = new DiskFlusher({
    delayMs: 5,
    onError: (error) => errors.push(error.code),
    sync: async (file) => {
      if (file !== 'ok') throw Object.assign(new Error(file), { code: file })
      synced.push(file)
    }
  })
  for (const file of ['ENOENT', 'EIO', 'ok']) flusher.touch(file)
  check(await pollFor(() => synced.length === 1, 2000), '前面的文件失败不影响后面的')
  check(errors.join() === 'EIO', '文件不存在不上报，磁盘错误上报', errors.join())
}

console.log('\n--- 退出前刷盘 ---')
{
  const files = []
  const { promise, resolve } = Promise.withResolvers()
  const flusher = new DiskFlusher({ delayMs: 5, sync: async file => {
    files.push(file)
    if (files.length === 1) await promise
  } })
  flusher.touch('first')
  assert(await pollFor(() => files.length === 1, 2000))
  flusher.touch('first')
  const done = flusher.drain()
  flusher.touch('last')
  check(files.length === 1, '退出复用在途刷盘而非并行刷')
  resolve()
  await done
  check(files.join() === 'first,first,last', '退出在最后一次追加刷完才返回')
  const failing = new DiskFlusher({ delayMs: 60_000, sync: async file => {
    if (file === 'bad') throw Object.assign(new Error('sync'), { code: 'EIO' })
    files.push(file)
  } })
  failing.touch('bad')
  failing.touch('good')
  await assert.rejects(failing.drain(), { code: 'EIO' })
  check(files.at(-1) === 'good', '刷盘失败不影响其他文件且退出能获知错误')
}

{
  const writes = Promise.all([
    patchSettings({ lang: 'en' }),
    patchSettings({ lang: 'zh-CN' }),
    rememberSession({ sessionId: 'during-quit', cwd: root, pinned: true }),
    saveQueue({ sessionId: 'during-quit', followUp: ['last'] })
  ])
  const results = await shutdown.runShutdownSteps([])
  const json = async path => JSON.parse(await readFile(path, 'utf8'))
  check(results.some(step => step.name === 'pending-writes' && step.ok), '退出流程等待已入队的持久化任务')
  check((await json(join(process.env.YAN_DATA_DIR, 'desktop.json'))).lang === 'zh-CN', '退出时最后一笔设置已落盘')
  check((await json(join(process.env.YAN_DATA_DIR, 'session-layout.json'))).entries[0].pinned, '退出时会话标记已落盘')
  check((await json(join(QUEUE_RECOVERY_DIR, 'during-quit.json'))).followUp[0] === 'last', '退出时排队消息已落盘')
  await writes
  const failed = Promise.withResolvers()
  shutdown.trackPendingWrite(failed.promise)
  const outcomes = await shutdown.runShutdownSteps([{ name: 'stop', run: () => { failed.reject(new Error('disk')) } }])
  check(outcomes.some(step => step.name === 'pending-writes' && !step.ok), '在其他退出步骤中提前失败的写入也会被记录')

  // 退出期间的业务性拒绝（乐观锁冲突、只读配置等）不能被当成写盘失败，也不应拦住更新安装
  const memDir = join(root, 'memory-biz')
  const roMemory = new ProjectMemory({ root: memDir, sessions: join(root, 'sessions'), readonly: true })
  const roCandidates = new CandidateStore({ root: memDir, sessions: join(root, 'sessions'), readonly: true })
  let bizSettled = false
  const bizOutcomes = await shutdown.runShutdownSteps([{
    name: 'biz-rejects',
    run: async () => {
      const p1 = updateSettings(() => { throw new Error('conflict') }).catch(() => undefined)
      const p2 = roMemory.manage({ action: 'add', text: 'x', scope: 'global' }).catch(() => undefined)
      const p3 = roCandidates.recordRun({ attempted: true }).catch(() => undefined)
      await Promise.all([p1, p2, p3])
      bizSettled = true
    }
  }])
  check(bizSettled && !bizOutcomes.some(step => step.name === 'pending-writes' && !step.ok), '退出期间业务性拒绝不会导致 pending-writes 失败', JSON.stringify(bizOutcomes))
  let bizCancelled = false
  const bizPreflight = await prepareUpdateAfterWriters(bizOutcomes, {
    prepare: async () => ({ install: true, reason: 'backed-up' }),
    cancel: () => { bizCancelled = true }
  })
  check(bizPreflight.install && !bizCancelled, '业务性拒绝不阻断退出时的更新安装', JSON.stringify(bizPreflight))

  // 真实写盘失败仍必须触发 pending-writes 失败并挡住更新安装
  const settingsPath = join(process.env.YAN_DATA_DIR, 'desktop.json')
  const backupSettings = await readFile(settingsPath, 'utf8')
  await rm(settingsPath)
  await mkdir(settingsPath)
  let realWriteOutcomes = []
  try {
    realWriteOutcomes = await shutdown.runShutdownSteps([{
      name: 'real-write-fail',
      run: async () => {
        await patchSettings({ lang: 'en' }).catch(() => undefined)
      }
    }])
  } finally {
    await rm(settingsPath, { recursive: true, force: true })
    await writeFile(settingsPath, backupSettings)
  }
  check(realWriteOutcomes.some(step => step.name === 'pending-writes' && !step.ok), '设置真实写盘失败仍会被 pending-writes 记录')
  let realCancelled = false
  const realPreflight = await prepareUpdateAfterWriters(realWriteOutcomes, {
    prepare: async () => ({ install: true, reason: 'backed-up' }),
    cancel: () => { realCancelled = true }
  }, { warn: () => undefined })
  check(!realPreflight.install && realPreflight.skipped === 'writers-unconfirmed' && realCancelled, '真实写盘失败仍会阻断退出时的更新安装')

  // Item 8：subagent 清理账本（cleared-usage.json）和排队恢复归档（.reclaimed）退出时写盘失败也必须被记录并阻断更新安装
  {
    const fsPromises = (await import('node:fs/promises')).default
    const { syncBuiltinESMExports } = await import('node:module')
    const histDir = join(root, 'subagent-ledger')
    await mkdir(histDir, { recursive: true })
    const hist = new SubagentHistory(histDir)
    await hist.save({ id: 'sub-ledger-1', parentSessionId: 's', task: 't', cwd: root, isolation: 'shared-cwd', status: 'done', startedAt: 1, transcript: [], toolCalls: 0, review: 'none', usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: 0.01 } }, root)
    const origOpen = fsPromises.open
    let ledgerOutcomes = []
    fsPromises.open = async (path, ...rest) => {
      if (String(path).includes('cleared-usage.json.')) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      return origOpen(path, ...rest)
    }
    syncBuiltinESMExports()
    try {
      ledgerOutcomes = await shutdown.runShutdownSteps([{
        name: 'ledger-fail',
        run: async () => {
          await pruneSubagentArchive(histDir, { keepCount: 0, keepDays: 1, now: Date.now() + 2 * 86400000 }).catch(() => undefined)
        }
      }])
    } finally {
      fsPromises.open = origOpen
      syncBuiltinESMExports()
    }
    check(ledgerOutcomes.some(step => step.name === 'pending-writes' && !step.ok), 'subagent 清理账本写盘失败在退出时被 pending-writes 记录')
    check(!!(await readFile(join(histDir, 'sub-ledger-1.json'), 'utf8')), '预写账本失败时保留原始记录')
    const ledgerPre = await prepareUpdateAfterWriters(ledgerOutcomes, { prepare: async () => ({ install: true, reason: 'backed-up' }), cancel: () => undefined }, { warn: () => undefined })
    check(!ledgerPre.install && ledgerPre.skipped === 'writers-unconfirmed', 'subagent 清理账本写盘失败会阻断退出更新安装')

    await saveQueue({ sessionId: 'archive-fail-s1', steering: ['m1'], followUp: [] })
    const origRename = fsPromises.rename
    let archiveCbCalled = false
    let archiveOutcomes = []
    fsPromises.rename = async (from, to) => {
      if (String(to).endsWith('.reclaimed')) throw Object.assign(new Error('rename failed'), { code: 'EIO' })
      return origRename(from, to)
    }
    syncBuiltinESMExports()
    try {
      archiveOutcomes = await shutdown.runShutdownSteps([{
        name: 'archive-fail',
        run: async () => { await loadQueue('archive-fail-s1', { onArchiveFailure: () => { archiveCbCalled = true } }) }
      }])
    } finally {
      fsPromises.rename = origRename
      syncBuiltinESMExports()
    }
    check(archiveCbCalled && archiveOutcomes.some(step => step.name === 'pending-writes' && !step.ok), '排队恢复归档 rename 失败在退出时被 pending-writes 记录')
    const archivePre = await prepareUpdateAfterWriters(archiveOutcomes, { prepare: async () => ({ install: true, reason: 'backed-up' }), cancel: () => undefined }, { warn: () => undefined })
    check(!archivePre.install && archivePre.skipped === 'writers-unconfirmed', '排队恢复归档失败会阻断退出更新安装')
  }
}

console.log('\n--- 真实文件 ---')
{
  const file = join(root, 'append.jsonl')
  await writeFile(file, '')
  let stop = false
  const flushing = (async () => { while (!stop) await syncFile(file) })()
  for (let i = 0; i < 300; i += 1) {
    appendFileSync(file, `${i}\n`)
    if (i % 10 === 0) await new Promise((done) => setImmediate(done))
  }
  stop = true
  await flushing
  const lines = (await readFile(file, 'utf8')).trim().split('\n')
  check(lines.length === 300 && lines.every((line, i) => line === String(i)), '边追加边刷，内容不丢不乱', lines.length)
  await assert.rejects(syncFile(join(root, 'missing')), { code: 'ENOENT' })
  check(true, '刷盘不会凭空建出文件')
}

const touched = []
diskFlush.touch = (file) => { if (file) touched.push(file) }
const norm = (file) => file.replaceAll('\\', '/')
const has = (file) => touched.some((item) => norm(item) === norm(file))

console.log('\n--- 主会话 ---')
{
  const cwd = join(root, 'project')
  await mkdir(cwd, { recursive: true })
  const sessionFile = join(root, 'sessions', 'main.jsonl')
  const agent = new AgentController({ push: () => undefined, cwd })
  agent.state = { sessionId: 'main', sessionFile, cwd }
  agent.handleEvent({ type: 'message_update', message: { role: 'assistant', content: [] } })
  check(!has(sessionFile), '流式增量不触发刷盘')
  agent.handleEvent({ type: 'message_end', message: { role: 'user', content: 'hi' } })
  check(has(sessionFile), '一条消息结束后刷会话文件')

  touched.length = 0
  agent.handleEvent({ type: 'message_start', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'cm', name: 'codemode', arguments: {} }] } })
  agent.handleEvent({ type: 'tool_execution_start', toolCallId: 'cm', toolName: 'codemode', args: {} })
  agent.handleEvent({ type: 'tool_execution_start', toolCallId: 'cm/1', toolName: 'write', args: { path: 'src/new.ts', content: 'x' }, parentToolCallId: 'cm' })
  check(!has(join(cwd, 'src/new.ts')), '写入工具开始时还不刷')
  agent.handleEvent({ type: 'tool_execution_end', toolCallId: 'cm/1', toolName: 'write', result: { content: [] }, isError: false, parentToolCallId: 'cm' })
  check(has(join(cwd, 'src/new.ts')), 'codemode 里嵌套的 write 结束后刷目标文件', touched.join())

  touched.length = 0
  agent.handleEvent({ type: 'tool_execution_start', toolCallId: 'sh', toolName: 'bash', args: { command: 'x' } })
  await wait(1500)
  await writeFile(join(cwd, 'from-shell.txt'), 'shell')
  agent.handleEvent({ type: 'tool_execution_end', toolCallId: 'sh', toolName: 'bash', result: { content: [] }, isError: false })
  check(await pollFor(() => has(join(cwd, 'from-shell.txt')), 8000), '命令行写出的文件也刷', touched.join())
}

console.log('\n--- 子代理 ---')
{
  touched.length = 0
  const archive = join(root, 'archive')
  await mkdir(archive, { recursive: true })
  const factory = countedRpcFactory()
  const controller = new SubagentController({
    cwd: archive, archiveDir: archive, createRpc: factory.createRpc,
    prepare: async (rootCwd, _id, isolation) => ({ isolation, rootCwd, cwd: join(archive, 'tree') }),
    onChange: () => {}, onFinished: () => {}
  })
  const started = await controller.start('刷盘', undefined, 'shared-cwd')
  assert.ok(started.ok, started.error)
  const sessionFile = join(archive, 'sessions', started.run.id, 'child.jsonl')
  await mkdir(dirname(sessionFile), { recursive: true })
  await writeFile(sessionFile, '{}\n')
  const rpc = factory.created[0]
  rpc.emit('event', { type: 'tool_execution_start', toolCallId: 'w', toolName: 'edit', args: { path: 'a.ts' } })
  check(!has(join(archive, 'tree', 'a.ts')), '子代理写入开始时还不刷')
  rpc.emit('event', { type: 'tool_execution_end', toolCallId: 'w', toolName: 'edit', result: {}, isError: false })
  check(has(join(archive, 'tree', 'a.ts')), '子代理写入按它自己的工作目录刷', touched.join())
  check(await pollFor(() => has(sessionFile), 2000), '子代理会话文件也刷', touched.join())
  await controller.stopAll()
}

check(!writesSession('message_update') && writesSession('agent_settled'), '只在 pi 追加记录的事件后刷')
await rm(root, { recursive: true, force: true }).catch(() => undefined)
console.log(`\n${checks} 项通过`)
process.exit(0)

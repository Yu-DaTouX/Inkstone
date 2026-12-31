#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createTestReport } from './lib/test-report.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bundleTestInMemory } from './lib/test-bundle.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'
import { electronStub } from './lib/test-suite.mjs'

const { report, check } = createTestReport()
const stub = `
const real = process.getBuiltinModule('fs/promises')
const log = () => (globalThis.__fsLog ??= [])
const name = (path) => String(path).replace(/^.*[\\\\/]/, '').replace(/\\.\\d+\\.[0-9a-f-]{36}\\.tmp$/, '.tmp')
export const link = (...a) => real.link(...a)
export const lstat = (...a) => real.lstat(...a)
export const mkdir = (...a) => real.mkdir(...a)
export const rm = (...a) => real.rm(...a)
export const writeFile = async (path, ...rest) => {
  log().push('writeFile:' + name(path))
  return real.writeFile(path, ...rest)
}
export async function rename(from, to) {
  log().push('rename:' + name(from) + '>' + name(to))
  if (to === globalThis.__refuseReplace) throw Object.assign(new Error('replace refused'), { code: 'EEXIST' })
  return real.rename(from, to)
}
export async function open(path, ...rest) {
  const handle = await real.open(path, ...rest)
  const label = name(path)
  log().push('open:' + label)
  return {
    writeFile: async (...a) => { log().push('write:' + label); return handle.writeFile(...a) },
    sync: async () => {
      log().push('sync:' + label)
      if (globalThis.__failSync) throw new Error('sync failed')
      return handle.sync()
    },
    close: async () => { log().push('close:' + label); return handle.close() }
  }
}
`

const out = await bundleTestInMemory({
  entryPoints: ['src/main/atomic-write.ts'],
  plugins: [testModulePlugin('fs-stub', {
    namespace: "fs-stub",
    imports: [[/^node:fs\/promises$/, 'fs-promises']],
    load: () => ({ contents: stub, loader: 'js' })
  })]
})
const root = await mkdtemp(join(tmpdir(), 'yan-atomic-durable-'))
const moduleFile = join(root, 'atomic.mjs')
await (await import('node:fs/promises')).writeFile(moduleFile, out.outputFiles[0].text)
const { atomicWriteFile } = await import(pathToFileURL(moduleFile).href)

try {
  process.stdout.write('\n▌耐久写：先刷盘再替换\n')
  await check('durable：写入、sync、关闭都在 rename 之前，且只 sync 临时文件', async () => {
    globalThis.__fsLog = []
    await atomicWriteFile(join(root, 'auth.json'), 'secret', { mode: 0o600, durable: true })
    assert.deepEqual(globalThis.__fsLog, ['open:auth.json.tmp', 'write:auth.json.tmp', 'sync:auth.json.tmp', 'close:auth.json.tmp', 'rename:auth.json.tmp>auth.json'])
    assert.equal(await readFile(join(root, 'auth.json'), 'utf8'), 'secret')
  })
  await check('非 durable：不打开句柄也不 sync', async () => {
    globalThis.__fsLog = []
    await atomicWriteFile(join(root, 'queue.json'), 'q')
    assert.deepEqual(globalThis.__fsLog, ['writeFile:queue.json.tmp', 'rename:queue.json.tmp>queue.json'])
  })
  await check('durable 与 syncDir 并用时目录 sync 在 rename 之后', async () => {
    globalThis.__fsLog = []
    await atomicWriteFile(join(root, 'desktop.json'), 'x', { durable: true, syncDir: true })
    const log = globalThis.__fsLog
    assert.ok(log.indexOf('sync:desktop.json.tmp') >= 0 && log.indexOf('sync:desktop.json.tmp') < log.indexOf('rename:desktop.json.tmp>desktop.json') && log.lastIndexOf('sync:' + root.split(/[\\/]/).pop()) > log.indexOf('rename:desktop.json.tmp>desktop.json'))
  })
  await check('sync 失败：抛错、关闭句柄、不留临时文件，原文件不变', async () => {
    const target = join(root, 'keep.json')
    await atomicWriteFile(target, 'old')
    globalThis.__fsLog = []
    globalThis.__failSync = true
    try {
      await assert.rejects(() => atomicWriteFile(target, 'new', { durable: true }), /sync failed/)
    } finally {
      globalThis.__failSync = false
    }
    assert.ok(globalThis.__fsLog.includes('close:keep.json.tmp'))
    assert.ok(!globalThis.__fsLog.some((entry) => entry.startsWith('rename:')))
    assert.equal(await readFile(target, 'utf8'), 'old')
    assert.deepEqual((await readdir(root)).filter((n) => n.endsWith('.tmp')), [])
  })
  await check('strictReplace：替换失败也不会把唯一的原件挪成备份再重试', async () => {
    const target = join(root, 'strict.json')
    await atomicWriteFile(target, 'old')
    globalThis.__fsLog = []
    globalThis.__refuseReplace = target
    try {
      await assert.rejects(() => atomicWriteFile(target, 'new', { durable: true, strictReplace: true }), /replace refused/)
    } finally {
      delete globalThis.__refuseReplace
    }
    assert.deepEqual(globalThis.__fsLog.filter((entry) => entry.startsWith('rename:')), ['rename:strict.json.tmp>strict.json'])
    assert.equal(await readFile(target, 'utf8'), 'old')
    assert.deepEqual((await readdir(root)).filter((n) => n.startsWith('strict.json.')), [])
  })

  // 验证三个同步持久化存储均启用 durable（writeFileSync 带 flush: true）
  const syncOut = await bundleTestInMemory({
    stdin: {
      contents: `
        export { createMailboxStore } from './src/main/session-mailbox-store'
        export { createSubagentNoticeStore } from './src/main/subagent-notice-store'
        export { createQuotaHost } from './src/main/quota-resume-host'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    external: ['@modelcontextprotocol/*'],
    plugins: [electronStub({ userData: root })]
  })
  const syncModuleFile = join(root, 'sync-stores.mjs')
  await (await import('node:fs/promises')).writeFile(syncModuleFile, syncOut.outputFiles[0].text)
  const syncStores = await import(pathToFileURL(syncModuleFile).href)
  const captureSyncWrites = async (run) => {
    const calls = []
    const orig = fs.writeFileSync
    fs.writeFileSync = (path, content, options) => {
      calls.push({ path: String(path), flush: options?.flush === true })
      return orig(path, content, options)
    }
    syncBuiltinESMExports()
    try {
      await run()
      return calls
    } finally {
      fs.writeFileSync = orig
      syncBuiltinESMExports()
    }
  }

  await check('session-mailbox-store 同步写入启用 durable (flush: true)', async () => {
    const file = join(root, 'session-messages.json')
    const calls = await captureSyncWrites(() => {
      syncStores.createMailboxStore(file).save({ letters: [], stopped: [], words: [] })
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].flush, true)
    assert.ok(JSON.parse(await readFile(file, 'utf8')).version === 1)
  })
  await check('subagent-notice-store 同步写入启用 durable (flush: true)', async () => {
    const file = join(root, 'subagent-notices.json')
    const calls = await captureSyncWrites(() => {
      syncStores.createSubagentNoticeStore(file).save({ s1: [] })
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].flush, true)
    assert.ok(JSON.parse(await readFile(file, 'utf8')).version === 1)
  })
  await check('quota-resume-host 同步写入启用 durable (flush: true)', async () => {
    const file = join(root, 'quota-resume.json')
    const host = syncStores.createQuotaHost(file, () => {}, () => {}, () => {})
    try {
      host.service.suspend()
      const calls = await captureSyncWrites(() => {
        host.service.arm({ sessionId: 'sync-durable-s1', provider: 'anthropic', errorAt: Date.now() }, true)
      })
      assert.equal(calls.length, 1)
      assert.equal(calls[0].flush, true)
      assert.equal(JSON.parse(await readFile(file, 'utf8')).waits[0].sessionId, 'sync-durable-s1')
    } finally {
      host.service.stop()
    }
  })
} finally {
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
}

process.stdout.write(`\n${report.fail === 0 ? '✅' : '❌'} 耐久写：${report.pass} 通过 / ${report.fail} 失败\n`)
process.exit(report.fail === 0 ? 0 : 1)

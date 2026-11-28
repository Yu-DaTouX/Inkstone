import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connectCdp, holdProbe, killTree, launchApp, storeHelpers } from './lib/app.mjs'
import { cleanEnv, freePort, newRunDir, parseArgs, sleep } from './lib/env.mjs'
import { startFakeModel } from './lib/fake-model.mjs'
import { memoryByKind, sampleProcessTree } from './lib/process-tree.mjs'
import { createSandbox, sandboxEnv } from './lib/sandbox.mjs'
import { importUserData } from './lib/user-data.mjs'

const { flags } = parseArgs(process.argv.slice(2), new Set(['runs', 'out', 'user-days', 'budget-mb', 'exe', 'restore']))
const userData = !!flags['user-data']
const userDays = Number(flags['user-days'] ?? 7)
const budgetMb = Number(flags['budget-mb'] ?? 400)
const exe = typeof flags.exe === 'string' ? flags.exe : null
const restore = typeof flags.restore === 'string' ? flags.restore : null

function writeRestore(box) {
  for (const bucket of readdirSync(box.sessionsDir)) {
    const name = readdirSync(join(box.sessionsDir, bucket)).find((item) => item.includes(restore))
    if (!name) continue
    const sessionFile = join(box.sessionsDir, bucket, name)
    writeFileSync(join(box.dataDir, 'exit-snapshot.json'), JSON.stringify({ version: 1, at: Date.now(), mode: 'save', runners: [{ id: 'r1', runId: 'r1', sessionFile, cwd: box.dataDir, generation: 1, running: false, waiting: false, failed: false, conn: 'ready', createdAt: Date.now(), lastActiveAt: Date.now() }] }))
    return sessionFile
  }
  throw new Error('副本里找不到要恢复的会话：' + restore)
}

function launch(env) {
  if (!exe) return launchApp(env)
  const child = spawn(exe, [], { env: cleanEnv(env), stdio: 'pipe', windowsHide: true })
  let log = ''
  child.stdout?.on('data', (chunk) => { log += chunk })
  child.stderr?.on('data', (chunk) => { log += chunk })
  return { child, log: () => log }
}
const runs = Math.max(1, Number(flags.runs ?? 3))
const outFile = typeof flags.out === 'string' ? flags.out : null

const median = (xs) => {
  const sorted = [...xs].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null
}

const COMPOSER_READY = `(() => { const s = window.__yanStore?.getState?.(); return (!s || s.conn === 'ready') && !!document.querySelector('.ProseMirror') })()`
const MARKS = `(() => {
  const nav = performance.getEntriesByType('navigation')[0]
  const paint = Object.fromEntries(performance.getEntriesByType('paint').map((e) => [e.name, Math.round(e.startTime)]))
  const marks = Object.fromEntries(performance.getEntriesByType('mark').filter((m) => m.name.startsWith('yan:')).map((m) => [m.name, Math.round(m.startTime)]))
  const boot = Object.fromEntries(performance.getEntriesByType('measure').filter((m) => m.name.startsWith('yan:boot:')).map((m) => [m.name.slice(9), Math.round(m.duration)]))
  return { timeOrigin: performance.timeOrigin, now: performance.now(), boot, domContentLoaded: Math.round(nav?.domContentLoadedEventEnd ?? 0), load: Math.round(nav?.loadEventEnd ?? 0), paint, marks }
})()`

async function waitReady(cdp, limitMs = 60000) {
  const end = Date.now() + limitMs
  while (Date.now() < end) {
    if (await cdp.evaluate(COMPOSER_READY).catch(() => false)) return Date.now()
    await sleep(10)
  }
  throw new Error('等待可输入超时')
}

let shared = null

async function once(index) {
  const fresh = !shared
  const fake = shared?.fake ?? await startFakeModel()
  const runDir = shared?.runDir ?? newRunDir(`perf-boot-${index}`)
  const box = shared?.box ?? createSandbox(runDir, { fakePort: fake.port })
  if (flags['reuse-box']) shared = { fake, runDir, box }
  const imported = userData && fresh ? importUserData(box, { days: userDays, budgetMb, ...(restore ? { include: [restore] } : {}) }) : null
  if (restore) writeRestore(box)
  const cdpPort = await freePort()
  const t0 = Date.now()
  const app = launch(sandboxEnv(box, { fake: true, cdpPort, probe: holdProbe }))
  let cdp
  const result = { run: index, runDir, ...(imported ? { imported } : {}) }
  try {
    cdp = await connectCdp(cdpPort, { shotDir: runDir })
    result.cdpMs = Date.now() - t0
    const msgWatch = restore ? (async () => {
      const msgEnd = Date.now() + 60000
      while (Date.now() < msgEnd && !(await cdp.evaluate('document.querySelectorAll("[data-msg-id]").length > 0').catch(() => false))) await sleep(20)
      return Date.now() - t0
    })() : null
    const readyAt = await waitReady(cdp)
    result.composerReadyMs = readyAt - t0
    const marks = await cdp.evaluate(MARKS)
    result.rendererStartMs = Math.round(marks.timeOrigin - t0)
    result.rendererBootMs = Math.round(readyAt - marks.timeOrigin)
    result.shellImportMs = (marks.marks['yan:shell-import-end'] ?? 0) - (marks.marks['yan:shell-import-start'] ?? 0)
    result.paint = marks.paint
    result.domContentLoaded = marks.domContentLoaded
    result.marks = marks.marks
    const listEnd = Date.now() + 30000
    let late = await cdp.evaluate(MARKS)
    while (Date.now() < listEnd && late.boot.listSessions === undefined) {
      await sleep(50)
      late = await cdp.evaluate(MARKS)
    }
    result.boot = late.boot
    if (msgWatch) result.messagesShownMs = await msgWatch
    result.sessionsListedMs = Math.round(late.timeOrigin - t0) + (late.marks['yan:bootstrap-start'] ?? 0) + (late.boot.listSessions ?? 0)
    result.sessionCount = await cdp.evaluate('window.__yanStore?.getState?.().sessions?.length ?? -1').catch(() => -1)
    await sleep(3000)
    result.memory = memoryByKind(sampleProcessTree(box.userData))
    if (!exe) await storeHelpers(cdp).until('s.conn === "ready"', 20000)
    const reloadStart = Date.now()
    await cdp.call('Page.reload')
    await sleep(200)
    const reloadReady = await waitReady(cdp)
    result.reloadToComposerMs = reloadReady - reloadStart
    const after = await cdp.evaluate(MARKS)
    result.reloadShellImportMs = (after.marks['yan:shell-import-end'] ?? 0) - (after.marks['yan:shell-import-start'] ?? 0)
    result.reloadPaint = after.paint
  } finally {
    cdp?.close()
    await sleep(300)
    result.mainLogTail = app.log().slice(-600)
    killTree(app.child.pid)
    if (!shared) fake.server.close()
  }
  return result
}

const results = []
for (let i = 1; i <= runs; i++) {
  const row = await once(i)
  results.push(row)
  console.log(JSON.stringify({ ...row, mainLogTail: undefined }))
}
const keys = ['cdpMs', 'composerReadyMs', 'sessionsListedMs', 'messagesShownMs', 'rendererStartMs', 'rendererBootMs', 'shellImportMs', 'reloadToComposerMs', 'reloadShellImportMs']
const summary = Object.fromEntries(keys.map((key) => [key, { median: median(results.map((r) => r[key])), all: results.map((r) => r[key]) }]))
summary.memoryTotalWorkingSetMB = { median: median(results.map((r) => r.memory?.total?.workingSetMB ?? 0)), all: results.map((r) => r.memory?.total?.workingSetMB ?? 0) }
summary.fcpMs = { median: median(results.map((r) => r.paint?.['first-contentful-paint'] ?? 0)), all: results.map((r) => r.paint?.['first-contentful-paint'] ?? 0) }
console.log('SUMMARY ' + JSON.stringify(summary))
if (outFile) {
  mkdirSync(join(outFile, '..'), { recursive: true })
  writeFileSync(outFile, JSON.stringify({ results, summary }, null, 2))
}
process.exit(0)

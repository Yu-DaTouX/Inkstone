#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const dir = await mkdtemp(resolve('node_modules/.inkstone-ui-request-reject-'))
try {
  const file = join(dir, 'ui.mjs')
  await build({
    stdin: { contents: "export * from './src/main/ui-requests'; export { consumeQuestionPush } from './src/renderer/src/state/push-consumers'; export { reduceSessionRuntime } from './src/renderer/src/state/session-runtime'", resolveDir: process.cwd() },
    outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent'
  })
  const { UiRequests, consumeQuestionPush, reduceSessionRuntime } = await import(pathToFileURL(file).href)
  const { ok: check, count: checks } = createCountingAssertions("✓ ")

  const events = []
  const ui = new UiRequests({ push: (event) => events.push(event), respondToPi: () => true })
  const ask = () => {
    const result = ui.requestHostUi({ method: 'input', title: 'q', message: 'm', timeout: 60_000 }).then(() => null, (error) => error)
    return { id: events.filter((e) => e.ch === 'ui-request').at(-1).payload.id, result }
  }
  const first = ask()
  const second = ask()
  ui.handleUi({ id: 'ext-1', method: 'select', title: '扩展提问', options: ['a'] })
  const requests = events.filter((e) => e.ch === 'ui-request').map((e) => e.payload)
  check(requests.length === 3 && ui.payloads.size === 3, '前置：三个待答提问')

  ui.rejectPendingHostUi('pi 已退出，问题请求已取消')
  const [errA, errB] = await Promise.all([first.result, second.result])
  check(errA instanceof Error && errB instanceof Error, '宿主提问被拒绝')
  const resolvedHost = events.filter((e) => e.ch === 'ui-resolved').map((e) => e.payload.id)
  check(resolvedHost.includes(first.id) && resolvedHost.includes(second.id), '每个宿主提问都推了 ui-resolved')
  check(events.filter((e) => e.ch === 'ui-resolved' && e.payload.id === first.id).every((e) => e.payload.by === 'discarded'), '退出丢弃标记为 discarded 而非 timeout')
  check(!ui.payloads.has(first.id) && !ui.payloads.has(second.id) && ui.payloads.has('ext-1'), '宿主提问的 payload 已删除，扩展提问仍在')
  check(!ui.pendingUiRequests().some((q) => q.id === first.id), '恢复流程不再看到已拒绝提问')

  ui.discardPending()
  const resolvedAll = events.filter((e) => e.ch === 'ui-resolved').map((e) => e.payload.id)
  check(resolvedAll.includes('ext-1') && ui.payloads.size === 0 && ui.pending.size === 0, 'discardPending 对其余提问推 ui-resolved 并清空')
  check(resolvedAll.filter((id) => id === first.id).length === 1, '同一提问不重复推送')

  let patch = { uiRequests: requests }
  for (const event of events.filter((e) => e.ch === 'ui-resolved')) {
    consumeQuestionPush(event, patch, { set: (value) => { patch = { ...patch, ...value } } })
  }
  check(patch.uiRequests.length === 0, '渲染端收到后移除全部提问卡')
  let cache = {}
  const runtime = { sessionId: 'A', runId: 'rA', generation: 1 }
  for (const q of requests) cache = reduceSessionRuntime(cache, runtime, { ch: 'ui-request', payload: q })
  for (const event of events.filter((e) => e.ch === 'ui-resolved')) cache = reduceSessionRuntime(cache, runtime, event)
  check(cache.A.uiRequests.length === 0, '会话缓存里也没有幽灵提问')
  const agentSource = await readFile('src/main/agent.ts', 'utf8')
  check(!agentSource.includes('ui.pending.clear()') && agentSource.split('this.ui.discardPending()').length === 3, 'agent 退出与停止路径都经 discardPending 撤销提问')

  // handleUi 不允许扩展传入非布尔 sensitive 覆盖归一化结果，远程仍须拒绝敏感输入
  ui.handleUi({ id: 'ext-secret-1', method: 'input', title: '请输入密钥', sensitive: 'yes' })
  const secretReq = ui.pendingUiRequests().find((q) => q.id === 'ext-secret-1')
  check(secretReq?.sensitive === true, '非布尔真值 sensitive 归一化为 true，不被 ...req 覆盖')
  const remoteBlocked = await ui.answerUiRemotely('ext-secret-1', { value: 'sk-123' })
  check(!remoteBlocked.ok && remoteBlocked.code === 'sensitive_confirmation_requires_desktop', '远程回答敏感输入框仍被拦截')
  ui.discardPending()

  const piEvents = []
  const piUi = new UiRequests({ push: (event) => piEvents.push(event), respondToPi: () => true }, 0)
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  piUi.handleUi({ id: 'pi-timeout', method: 'confirm', title: 't', timeout: 30 })
  piUi.handleUi({ id: 'pi-answered', method: 'confirm', title: 't', timeout: 30 })
  piUi.handleUi({ id: 'pi-none', method: 'confirm', title: 't' })
  await piUi.respondUi({ id: 'pi-answered', confirmed: true })
  await sleep(120)
  const timedOut = piEvents.filter((e) => e.ch === 'ui-resolved' && e.payload.id === 'pi-timeout')
  check(timedOut.length === 1 && timedOut[0].payload.by === 'timeout', 'pi 侧超时后主进程同步清掉待答并推一次 ui-resolved(timeout)')
  check(!piUi.pending.has('pi-timeout') && !piUi.payloads.has('pi-timeout') && !piUi.pendingUiRequests().some((q) => q.id === 'pi-timeout'), '过期提问不再出现在快照里')
  const answered = piEvents.filter((e) => e.ch === 'ui-resolved' && e.payload.id === 'pi-answered')
  check(answered.length === 1 && answered[0].payload.by === 'desktop', '期间正常作答的只推一次，到期不重复推')
  check(piUi.pending.has('pi-none'), '没有 timeout 的请求保持待答')
  piUi.discardPending()
  console.log(`ui-request-reject: ${checks()} 项通过`)
} finally {
  await rm(dir, { recursive: true, force: true })
}

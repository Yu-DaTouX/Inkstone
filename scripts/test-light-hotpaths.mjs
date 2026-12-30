import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { build } from 'esbuild'
import { bundleTestInMemory, importTestBundle } from './lib/test-bundle.mjs'
import ts from 'typescript'

const source = await readFile('src/main/index.ts', 'utf8')
const agentIpcSource = await readFile('src/main/ipc/agent-ipc.ts', 'utf8')
const temp = await mkdtemp(join(tmpdir(), 'inkstone-hotpaths-'))
const previous = process.env.YAN_DATA_DIR
process.env.YAN_DATA_DIR = temp
let checks = 0
const check = (condition, label) => { assert(condition, label); checks++ }
try {
  const sourceTree = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
  const ownershipHelperNames = ['targetMatchesExpected', 'resolveExpectedTarget', 'pinSendTarget', 'pinnedTargetMatches']
  const ownershipHelpers = ownershipHelperNames.map(name => {
    const node = sourceTree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
    assert(node, `Missing production helper: ${name}`)
    return node.getText(sourceTree)
  }).join('\n')
  const { normalizeExpectedRuntime } = await importTestBundle({ entryPoints: [resolve('src/main/runs/expected-runtime.ts')] })
  assert(normalizeExpectedRuntime, 'Missing production helper: normalizeExpectedRuntime')
  const { RuntimeRef } = await importTestBundle({ entryPoints: [resolve('src/shared/runs.ts')] })
  assert(RuntimeRef?.matches, 'Missing production helper: RuntimeRef.matches')
  const ownershipDeps = `const normalizeExpectedRuntime = globalThis.normalizeExpectedRuntime;\n` + ownershipHelpers
  const compileHandler = async (name, end, ports, prelude = '') => {
    const start = agentIpcSource.indexOf(`  handle('yan:${name}',`)
    assert(start >= 0)
    const text = agentIpcSource.slice(start, agentIpcSource.indexOf(end, start))
    const { transform } = await import('esbuild')
    const js = await transform(ownershipDeps + '\n' + prelude + '\n' + text, { loader: 'ts', target: 'es2022' })
    let callback
    vm.runInNewContext(js.code, { RuntimeRef, normalizeExpectedRuntime, noteMessageSent: () => {}, sendProjectMessage: (_agent, _text, deliver) => deliver(), ...ports, handle: (_channel, handler) => { callback = handler } })
    return callback
  }

  const guardCompiled = await bundleTestInMemory({ entryPoints: [resolve('src/main/session-send-guard.ts')] })
  const { guardSameCwdExecute } = await import(
    `data:text/javascript;base64,${Buffer.from(guardCompiled.outputFiles[0].text).toString('base64')}`
  )

  let sent, captured = 0, aborted = 0
  let busyElsewhere = false
  const agent = { running: true, workingDirectory: temp, getState: () => ({ sessionId: 'session-a' }), hasRunningBash: () => false, noteUserMessage: () => () => {},
    send: (...args) => { sent = args; return { ok: true } }, abort: async () => { aborted++; return { steering: ['queued'], followUp: [] } } }
  const runners = {
    activeRunnerId: 'a',
    agentOf: id => id === 'a' ? agent : undefined,
    needsIsolation: () => false,
    runtimeOf: id => id === 'a' ? { runId: id, generation: 1, sessionId: agent.getState()?.sessionId, sessionFile: agent.getState()?.sessionFile } : undefined,
    guardExecute: id => {
      const target = id === 'a' ? agent : undefined
      return guardSameCwdExecute(
        target ? { runnerId: id, cwd: target.workingDirectory, selfBusy: target.getState()?.isAgentRunning === true } : null,
        () => busyElsewhere
      )
    },
    admitExecute: () => ({ ok: true, token: 1 }),
    releaseExecute: () => {}
  }
  const cancelled = []
  const ports = { runners, deps: { runners: () => runners, cancelQuotaWait: id => cancelled.push(id) }, reserveWorkspaceMutation: () => () => {}, warnSharedCwdOnce: () => {}, userMessageSent: () => {},
    getSettings: async () => ({ checkpointsEnabled: true }), captureCheckpoint: async () => { captured++ }, ac: () => agent,
    startAgent: async () => { throw Error('unexpected restart') } }
  const send = await compileHandler('send', '  const queueAgent =', ports)
  const preparing = send('normal message')
  check(cancelled.join() === 'session-a' && captured === 0, '准备检查点前即取消目标会话的额度等待')
  check((await preparing).ok && sent[0] === 'normal message', '普通发送无需旧目标/模式存储即可到达当前实例')
  check(captured === 1, '普通发送保留检查点')
  await send('steer message', undefined, 'steer')
  check(captured === 1 && sent[2] === 'steer', '插话不创建检查点且保留发送模式')
  agent.getState = () => ({ sessionId: 'session-a', isAgentRunning: true })
  await send('queued message')
  check(captured === 1, '忙碌会话发送保持队列语义')

  agent.getState = () => ({ sessionId: 'session-a' })
  busyElsewhere = true
  const beforeSent = sent
  const rejected = await send('blocked message')
  check(rejected && rejected.ok === false && /同一工作目录/.test(rejected.error ?? ''), '同 cwd 冲突时发送前置复核拒绝')
  check(sent === beforeSent, '被拒绝的发送不调用实例 send')
  check(captured === 1, '被拒绝的发送不创建检查点')
  busyElsewhere = false

  agent.getState = () => ({ sessionId: 'session-a', isAgentRunning: true })
  const stopRunnerStart = source.indexOf('const stopRunner = async')
  assert(stopRunnerStart >= 0, 'Missing production helper: stopRunner')
  const stopRunnerSource = source.slice(stopRunnerStart, source.indexOf('\n\n', stopRunnerStart))
  const abort = await compileHandler('abort', "  handle('yan:runBash'", ports, stopRunnerSource)
  const cleared = await abort()
  check(aborted === 1 && cleared.steering[0] === 'queued', '停止直接终止当前实例，并返回排队文本')
  check((await readdir(temp)).length === 0, '发送与停止不会创建任何旧模式/目标文件')
  const bundle = async (file, name) => {
    const out = join(temp, name + '.mjs')
    await build({ entryPoints: [resolve(file)], outfile: out, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
      plugins: [{ name: 'isolated-electron', setup(build) {
        build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }))
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `export const app={getPath:()=>${JSON.stringify(temp)},getLocale:()=> 'zh-CN'};` }))
      } }] })
    return import(pathToFileURL(out).href)
  }

  const catalog = await bundle('src/main/capabilities/catalog.ts', 'catalog')
  const built = catalog.buildCatalog([])
  check(built.capabilities.some(c => c.id === 'builtin:subagent.start' && c.source.location.includes('--model')), '保留指定模型子任务的可执行指引')
  console.log(`PASS: light hotpaths ${checks} checks; no inference`)
} finally {
  if (previous === undefined) delete process.env.YAN_DATA_DIR; else process.env.YAN_DATA_DIR = previous
  await rm(temp, { recursive: true, force: true })
}

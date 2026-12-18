import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { probeResult } from './lib/live-result.mjs'
import { join } from 'node:path'
import ts from 'typescript'
import { defaultLiveCases, localProviderCases, validateSyntheticSelection, syntheticEnvironment } from './lib/live-synthetic-isolation.mjs'

assert.deepEqual(defaultLiveCases({ ui: { cost: 0 }, paid: { cost: 1 }, quota: { cost: 0, needsCredentials: true }, install: { cost: 0, needsDownload: true } }), ['ui'])
const owned = {
  ui: { cost: 0 },
  isolation: { cost: 0, abSessions: true },
  hardkill: { cost: 0, hardKillAfterIntermediateTiming: true },
  restarting: { cost: 0, restart: { probe: 'scripts/probe/x.js' } }
}
assert.deepEqual(defaultLiveCases(owned), ['ui'], '默认集合不选独占本机 provider fixture 的场景')
assert.deepEqual(localProviderCases(['ui', 'isolation', 'hardkill', 'restarting'], owned), ['isolation', 'hardkill', 'restarting'])
assert.deepEqual(localProviderCases(['ui', 'missing'], owned), [], '没有场景表条目的名字不算独占 provider')
assert.deepEqual(
  localProviderCases(defaultLiveCases(owned), owned),
  [],
  '默认集合不会触发「本机 provider fixture 场景请分开运行」'
)
assert.doesNotThrow(() => validateSyntheticSelection(['ui'], { ui: { cost: 0 } }, true))
assert.throws(() => validateSyntheticSelection(['ui'], { ui: { cost: 0 } }, false), /isolated/)
assert.throws(() => validateSyntheticSelection(['model'], { model: { cost: 1 } }, true), /model-dependent/)
assert.throws(() => validateSyntheticSelection(['missing'], {}, true), /model-dependent/)
assert.throws(() => validateSyntheticSelection(['quota'], { quota: { cost: 0, needsCredentials: true } }, true), /model-dependent/)
const env = { PATH: 'keep', YAN_TEST_SYNTHETIC_ONLY: '1', ANTHROPIC_API_KEY: 'secret', OPENAI_API_KEY: 'secret',
  GOOGLE_APPLICATION_CREDENTIALS: 'personal.json', AWS_PROFILE: 'personal', AWS_SECRET_ACCESS_KEY: 'secret',
  AZURE_OPENAI_TOKEN: 'secret', COMMANDCODE_API_TOKEN: 'secret',
  SOME_AUTH_TOKEN: 'secret', ACCESS_TOKEN: 'secret', YAN_CLI_URL: 'host', YAN_SESSION_ID: 'real', ELECTRON_RUN_AS_NODE: '1' }
assert.deepEqual(syntheticEnvironment(env), { PATH: 'keep', YAN_TEST_SYNTHETIC_ONLY: '1', PI_OFFLINE: '1' })
assert.equal(env.OPENAI_API_KEY, 'secret', 'do not mutate caller environment')

const source = readFileSync(new URL('./test-live.mjs', import.meta.url), 'utf8')
const ast = ts.createSourceFile('test-live.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
const seed = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'seedSessions')
assert.ok(seed)
let writes = 0
const fail = () => { throw new Error('personal file access in synthetic mode') }
const count = () => { writes++ }
const context = vm.createContext({
  SYNTHETIC_ONLY: true, join, homedir: () => 'personal-home', mkdirSync() {},
  existsSync: fail, copyFileSync: fail, readdirSync: fail, statSync: fail,
  process: { env: { YAN_TEST_EXTRA_SESSIONS: 'personal.jsonl' } }, console,
  writeBranchFamily: () => { writes += 3 }, writePlainSession: count
})
vm.runInContext(seed.getText(ast), context)
assert.equal(vm.runInContext("seedSessions('temporary-sessions')", context), 5)
assert.equal(writes, 5)
console.log('live-synthetic-isolation: selection, credentials/environment stripping and synthetic-only session seed passed')

assert.equal(probeResult('仅标题', 0).ok, false)
assert.equal(probeResult('  ✓ 第一项\n  ✓ 第二项', 0).checks, 2)
assert.equal(probeResult('ready', 0, { ok: true, text: '✓ 驱动断言' }).ok, true)
assert.equal(probeResult('✓ 好\n✗ 坏', 0).ok, false)
assert.equal(probeResult('✓ 好', 1).ok, false)
assert.equal(probeResult('✓ 好', 0, { ok: false }).ok, false)

const probeDirectory = new URL('./probe/', import.meta.url)
const helper = readFileSync(new URL('workspace-helper.js', probeDirectory), 'utf8')
for (const name of readdirSync(probeDirectory)) {
  if (/\.[cm]js$/.test(name)) execFileSync(process.execPath, ['--check', fileURLToPath(new URL(name, probeDirectory))])
  if (!name.endsWith('.js')) continue
  const probe = readFileSync(new URL(name, probeDirectory), 'utf8')
  new vm.Script(name === 'workspace-helper.js' ? probe : `${helper}\n${probe}`, { filename: name })
}

const probeWindow = { __yanComposer: {} }
const probeContext = vm.createContext({ window: probeWindow, document: { querySelector: selector => selector }, setTimeout })
vm.runInContext(helper, probeContext)
const { byTestId, checkLines, checkIndented, until, untilAsync, lastJson, cliRunner, readJsonFile } = probeWindow.__yanProbe
assert.equal(byTestId('composer-input'), '[data-testid="composer-input"]')
const lines = []
checkLines(lines)(true, '成功', '旧探针忽略第三个参数')
checkLines(lines, true)(false, '失败', '错误')
checkIndented(lines)(true, '完成')
assert.deepEqual(lines, ['  ✓ 成功', '  ✗ 失败  错误', '  ✓ 完成'])
assert.equal(await until(() => true, 100), true)
assert.equal(await untilAsync(async () => true, 100), true)
assert.equal(await until(() => { throw new Error('not yet') }, 0), false)
assert.equal(lastJson('log\n{"ok":true}\n{invalid}').ok, true)

let command
probeWindow.yan = { async runBash(value) { command = value } }
const runner = cliRunner({ getState: () => ({ messages: [
  { role: 'bash', bash: { exitCode: 0 }, toolCalls: [{ status: 'done', output: '{"ok":true}' }] }
] }) }, 200)
assert.equal((await readJsonFile(runner, 'receipt.json')).ok, true)
assert.match(command, /receipt\.json/)
console.log('live probe helpers: syntax, selectors, status output, polling and CLI receipts passed')

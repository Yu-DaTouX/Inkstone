import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createJiti } from 'jiti'

const cwd = await mkdtemp(join(tmpdir(), 'yan-fast-'))
const archiveDir = join(cwd, 'archive')
process.env.YAN_DATA_DIR = cwd
process.env.PI_CODING_AGENT_DIR = join(cwd, 'pi')
const jiti = createJiti(import.meta.url)
const { SubagentController } = await jiti.import('../src/main/subagents.ts')
const { SubagentService } = await jiti.import('../src/main/subagent-service.ts')
const context = { cwd, parentSessionId: 'test', model: 'openai-codex/gpt-6.3-astra' }
let globalFast = false
let env
let finished
const controller = () => new SubagentController({
  ...context, archiveDir, freeMemory: () => 8 * 1024 ** 3, onChange() {},
  onFinished(run) { finished = run },
  providerProtocolEnv: () => ({ PI_PROVIDER_FAST_MODE: globalFast === 'ultrafast' ? globalFast : globalFast ? '1' : '0', PI_PROVIDER_THINKING_DISPLAY: 'updates' }),
  createRpc({ protocolEnv }) {
    env = protocolEnv
    return Object.assign(new EventEmitter(), {
      running: true, spawn() {}, async close() {},
      async command() { return { success: true } }
    })
  }
})
let ctrl = controller()
const service = new SubagentService({})
service.get = async () => ctrl
const run = (action, params) => service.capabilityHost.run(`subagent.${action}`, params, context)
const start = (params = {}) => run('start', { task: 'test', isolation: 'none', ...params })
const send = (id, params = {}) => run('send', { id, message: 'continue', ...params })
const check = (receipt, expected) => {
  assert.equal(receipt.summary.fastMode, expected)
  assert.equal(receipt.data.fastMode, expected)
  assert.equal(env.PI_PROVIDER_FAST_MODE, expected === 'ultrafast' ? expected : expected ? '1' : '0')
  assert.equal(env.PI_PROVIDER_THINKING_DISPLAY, 'updates')
}

const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  res.end(JSON.stringify({ ok: true, summary: JSON.parse(body).params }))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
async function cli(...args) {
  const { stdout } = await promisify(execFile)(process.execPath, ['resources/yan-cli/yan.mjs', 'subagent', ...args], {
    env: { YAN_CLI_URL: `http://127.0.0.1:${server.address().port}`, YAN_CLI_TOKEN: 'test', YAN_SESSION_ID: 'test', YAN_PROJECT_ID: 'test' }
  })
  return JSON.parse(stdout).summary
}
try {
  const on = await cli('start', '--task', 'test', '--fast')
  assert.equal(on.fastMode, true)
  const off = await cli('send', '--id', 'sub-12345678', '--message', 'test', '--no-fast')
  assert.equal(off.fastMode, false)
  await assert.rejects(cli('start', '--task', 'test', '--fast', '--no-fast'), /fastMode/)
  const request = join(cwd, 'subagent.json')
  await writeFile(request, JSON.stringify({ task: 'test', fastMode: false }))
  assert.equal((await cli('start', '--request-file', request)).fastMode, false)
  await assert.rejects(start({ fastMode: 'false' }), /fastMode/)
  for (const fastMode of [true, false]) await assert.rejects(start({ fastMode, fork: true }), /fork/)
  await assert.rejects(start({ model: 'other/model', fastMode: true }), /--fast/)
  for (const [global, override, expected] of [
    [false, undefined, false],
    [false, on.fastMode, true],
    [true, undefined, false],
    ['ultrafast', undefined, false],
    ['ultrafast', on.fastMode, true],
    ['ultrafast', off.fastMode, false],
    [true, off.fastMode, false]
  ]) {
    globalFast = global
    const receipt = await start({ fastMode: override })
    check(receipt, expected)
    const { id } = receipt.summary
    assert.equal((await run('get', { id })).summary.fastMode, expected)
    assert.equal((await run('list', {})).summary.runs.find(r => r.id === id).fastMode, expected)
    await assert.rejects(send(id, { fastMode: !expected }), /send/)
    await ctrl.stop(id)
    assert.equal(finished.fastMode, expected)
  }
  const { id } = finished
  const dir = join(archiveDir, 'sessions', id)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'test.jsonl'), JSON.stringify({ type: 'session', id: 'test', cwd }) + '\n')
  ctrl = controller()
  await ctrl.loadHistory()
  assert.equal(ctrl.get(id).fastMode, false)
  assert.equal((await ctrl.getFull(id)).fastMode, false)
  await assert.rejects(send(id, { model: 'other/model', fastMode: true }), /--fast/)
  check(await send(id), false)
  await ctrl.stop(id)
  check(await send(id, { fastMode: true }), true)
  await ctrl.stop(id)
  globalFast = false
  check(await send(id), true)
  await ctrl.stop(id)
  check(await send(id, { fastMode: false }), false)
  globalFast = true
  const unsupported = await start({ model: 'other/model' })
  assert.equal(unsupported.summary.fastMode, false)
  await ctrl.stop(unsupported.summary.id)
  const interrupted = await start({ fastMode: false })
  const recovered = controller()
  await recovered.loadHistory()
  assert.equal(recovered.get(interrupted.summary.id).fastMode, false)
  assert.equal(recovered.get(interrupted.summary.id).endReason, 'interrupted')
  console.log('subagent fast mode OK')
} finally {
  server.close()
  await ctrl.stopAll()
  await rm(cwd, { recursive: true, force: true })
}

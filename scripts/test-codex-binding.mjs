import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, writeFile, readFile, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = await mkdtemp(join(tmpdir(), 'yan-codex-fixture-'))
process.env.YAN_PI_DIR = join(root, 'agent')
process.env.YAN_DATA_DIR = join(root, 'data')
const credential = (name, rev, expires = Date.now() + 3600000) => ({ type: 'oauth', accountId: 'shared',
  access: `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'shared', chatgpt_user_id: name }, rev })).toString('base64url')}.sig`, refresh: `fake-${name}-${rev}`, expires })
try {
  await mkdir(process.env.YAN_PI_DIR)
  const bundle = join(root, 'host.mjs')
  const auth = join(process.env.YAN_PI_DIR, 'auth.json')
  const counter = join(root, 'rotations')
  const electron = join(root, 'electron.mjs')
  await writeFile(electron, `import { appendFile } from 'node:fs/promises'
    const credential = ${credential}
    export const session = {}
    export const app = { isPackaged: false, getPath: () => ${JSON.stringify(root)}, getLocale: () => 'zh-CN', getVersion: () => 'fixture' }
    export const net = { fetch: async (_, init) => {
      const name = new URLSearchParams(init.body).get('refresh_token').split('-')[1]
      await appendFile(${JSON.stringify(counter)}, name)
      if (globalThis.slowRefresh) await globalThis.slowRefresh()
      else await new Promise(r => setTimeout(r, 250))
      const fresh = credential(name, 2)
      return Response.json({ access_token: fresh.access, refresh_token: fresh.refresh, expires_in: 3600 })
    } }`)
  await build({ stdin: { contents: `export * from './src/main/native-session-io'; export * from './src/main/session-transfer'; export * from './src/main/codex-token'; export * from './src/main/codex-routing'; export * from './src/main/codex-accounts'; export * from './src/main/codex-rpc'; export * from './src/main/image-credentials';`, resolveDir: process.cwd() },
    outfile: bundle, platform: 'node', format: 'esm', bundle: true, alias: { electron } })
  const m = await import(pathToFileURL(bundle).href)
  await assert.rejects(m.refreshCodexCredential('fake-refresh', 'shared', async (_, init) => {
    assert.equal(init.redirect, 'error')
    return new Response('fake-refresh echoed by proxy', { status: 503 })
  }), error => error.message.includes('503') && !error.message.includes('fake-refresh'))
  const base = 'openai-codex'
  const login = async (name) => { await writeFile(auth, JSON.stringify({ [base]: credential(name, 1, 1) })); await m.captureActiveCodexAccount() }
  await login('A'); await login('B')
  const [a, b] = [...(await m.codexInstances()).keys()]
  const slots = await m.codexInstances()
  const cards = [a, b].map((slot, i) => ({ key: slots.get(slot), source: 'yan', provider: base, status: 'ok', switchable: true, windows: [{ used: i ? 40 : 99, total: 100 }] }))
  assert.equal(m.chooseCodexSlot(slots, cards, a, true), b)
  assert.equal(m.chooseCodexSlot(slots, cards, a, false), b)
  assert.equal(m.chooseCodexSlot(slots, cards, b, false), b)
  assert.equal(m.chooseCodexSlot(slots, cards.slice(1), a, false), undefined)
  assert.equal(m.chooseCodexSlot(slots, cards.slice(0, 1), a, true), undefined)
  assert.equal(m.chooseCodexSlot(slots, cards, 'missing', true), undefined)
  const worker = join(root, 'worker.mjs')
  await writeFile(worker, `import {codexAccess} from './host.mjs'; const r = await codexAccess(process.argv[2]); if (!r?.access || 'refresh' in r) process.exitCode = 1`)
  for (const slot of [a, b]) {
    const children = [1, 2].map(() => spawn(process.execPath, [worker, slot], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] }))
    assert.deepEqual(await Promise.all(children.map(async c => (await once(c, 'exit'))[0])), [0, 0])
  }
  assert.equal(await readFile(counter, 'utf8'), 'AB')
  assert.equal(JSON.parse(await readFile(auth, 'utf8'))[base].refresh, credential('B', 2).refresh)
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  globalThis.slowRefresh = () => { entered.resolve(); return release.promise }
  await writeFile(auth, JSON.stringify({ [base]: credential('B', 3, 1) }))
  const refreshing = m.codexAccess(b)
  await entered.promise
  const other = m.codexAccess(a)
  const winner = await Promise.race([other.then(() => 'A'), new Promise(r => setTimeout(() => r('blocked'), 500))])
  release.resolve()
  await refreshing
  delete globalThis.slowRefresh
  assert.equal(winner, 'A', 'pending refresh must not stall an independent valid account')
  assert.equal((await other).access, credential('A', 2).access)
  // Lose exactly the first local write after a successful remote rotation.
  const open = fs.open
  let failures = 0
  await writeFile(auth, JSON.stringify({ [base]: credential('B', 4, 1) }))
  const beforeRetry = await readFile(counter, 'utf8')
  try {
    fs.open = async (path, ...args) => {
      if (String(path).startsWith(auth + '.') && !failures++) throw Object.assign(new Error('fixture IO'), { code: 'EIO' })
      return open(path, ...args)
    }
    syncBuiltinESMExports()
    assert.equal((await m.codexAccess(b)).access, credential('B', 2).access)
    assert.equal(await readFile(counter, 'utf8'), beforeRetry + 'B')
    assert.equal(JSON.parse(await readFile(auth, 'utf8'))[base].refresh, credential('B', 2).refresh)
    assert.equal(failures, 2)
  } finally {
    fs.open = open
    syncBuiltinESMExports()
  }
  const rpc = (id, args = [], hostCodex = true) => {
    const bridge = new m.CodexRpc(args, !args.length)
    let sessionId = id
    const events = []
    const command = (type, body = {}) => bridge.command(type, body, async (payload) => {
      events.push(type)
      if (type === 'set_model') assert.equal(payload.provider, base)
      if (type === 'fork') sessionId += '-fork'
      const model = { id: 'gpt-6-luna', provider: base }
      return { type: 'response', command: type, success: true, data: { sessionId, hostCodex, model, models: [model] } }
    })
    return { bridge, command, events, grant: () => bridge.grant({ sessionId }) }
  }
  const race = rpc('race')
  await race.command('get_state')
  const requested = Promise.withResolvers(), response = Promise.withResolvers()
  const selecting = race.bridge.command('set_model', { provider: a }, async () => {
    requested.resolve()
    return response.promise
  })
  await requested.promise
  await race.command('switch_session')
  const nextState = async () => ({ success: true, data: { sessionId: 'next', hostCodex: true, model: { provider: base } } })
  await race.bridge.command('get_state', {}, nextState)
  response.resolve({ success: true })
  await selecting
  assert.equal((await rpc('next').command('get_state')).data.model.provider, b, 'late selection must not rebind the new session')
  const implicit = rpc('implicit')
  assert.equal((await implicit.command('get_state')).data.model.provider, b)
  assert.equal((await implicit.command('prompt')).success, true)
  assert.equal(await implicit.grant(), credential('B', 2).access)
  assert((await m.switchCodexAccount(slots.get(a))).ok)
  await implicit.command('get_available_models')
  assert.equal(await implicit.grant(), credential('B', 2).access, 'catalog changes must not switch an existing conversation')
  assert.equal((await rpc('implicit').command('get_state')).data.model.provider, b)
  assert((await m.switchCodexAccount(slots.get(b))).ok)
  const left = rpc('left'), right = rpc('right')
  await Promise.all([left, right].map(r => r.command('get_state')))
  assert.deepEqual((await left.command('get_available_models')).data.models.map(x => x.provider), [a, b])
  await Promise.all([left.command('set_model', { provider: a }), right.command('set_model', { provider: b })])
  assert.deepEqual(await Promise.all([left.grant(), right.grant()]), [credential('A', 2).access, credential('B', 2).access])
  await left.command('set_model', { provider: b })
  const restarted = rpc('left')
  assert.equal((await restarted.command('get_state')).data.model.provider, b)
  await restarted.command('fork'); await restarted.command('get_state')
  assert.equal(await restarted.grant(), credential('B', 2).access)
  assert.equal(await restarted.bridge.grant({ sessionId: 'left' }), undefined)
  const source = join(root, 'history.jsonl')
  await writeFile(source, [JSON.stringify({ type: 'session', id: 'left', version: 3, cwd: root, timestamp: new Date().toISOString() }),
    JSON.stringify({ type: 'model_change', id: 'm1', parentId: null, provider: base, modelId: 'gpt-6-luna' })].join('\n') + '\n')
  const exported = await m.exportSession(source, join(root, 'history.json'))
  assert(exported.ok)
  assert((await m.switchCodexAccount(slots.get(a))).ok)
  const imports = [await m.importSession(exported.path, root), await m.importSessionJsonl({ sourcePath: source, sessionDir: root, freshSessionId: true })]
  const providers = []
  for (const item of imports) {
    assert(item.ok)
    assert.notEqual(item.sessionId, 'left')
    providers.push((await rpc(item.sessionId).command('get_state')).data.model.provider)
  }
  assert.deepEqual(providers, [b, b])
  assert((await m.switchCodexAccount(slots.get(b))).ok)
  const job = rpc('job', ['--model', `${a}/gpt-6-luna`])
  await job.command('get_state')
  assert.deepEqual(job.bridge.args, ['--model', `${base}/gpt-6-luna`])
  assert.equal(await job.grant(), credential('A', 2).access)
  const legacy = rpc('left', [], false)
  await legacy.command('get_state')
  assert.equal((await legacy.command('get_available_models')).data.models.length, 1)
  assert.equal((await legacy.command('prompt')).success, false)
  assert.equal(await legacy.grant(), undefined)
  assert.equal((await m.imageCredentialsFor(b).codex()).access, credential('B', 2).access)
  await m.removeCodexAccount((await m.codexInstances()).get(b))
  assert.equal(await m.imageCredentialsFor(b).codex(), null)
  for (const type of ['prompt', 'compact', 'follow_up', 'steer']) assert.equal((await right.command(type)).success, false)
  assert(!right.events.includes('prompt'))
  assert.equal(await right.grant(), undefined)
  assert.equal((await right.command('set_model', { provider: a })).success, true)
  assert.equal(await right.grant(), credential('A', 2).access)
  const index = join(process.env.YAN_DATA_DIR, 'codex-bindings.json')
  assert(!/shared|fake-|fixture\.|@/.test(await readFile(index, 'utf8')))
  await writeFile(index + '.partial', '{')
  assert.equal((await rpc('left').command('get_state')).data.model.provider, b)
  const intact = await readFile(index)
  await rm(index)
  const cleanProcess = await import(pathToFileURL(bundle).href + '?restart')
  const lost = new cleanProcess.CodexRpc([], true)
  const send = async () => ({ success: true, data: { sessionId: 'left', hostCodex: true, model: { provider: base } } })
  await lost.command('get_state', {}, send)
  assert.equal((await lost.command('prompt', {}, send)).success, false, 'lost index must not be treated as first use')
  await assert.rejects(cleanProcess.codexInstances())
  await writeFile(index, intact)
  assert.equal((await rpc('left').command('get_state')).data.model.provider, b)
  await writeFile(index, '{')
  const broken = rpc('right'); await broken.command('get_state')
  assert.equal((await broken.command('prompt')).success, false)
  console.log('双进程主备刷新、匿名绑定、换号、重启、fork、短请求、图片、缺号、旧 pi 和损坏索引通过')
} finally { await rm(root, { recursive: true, force: true }) }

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
const legacyCredential = (accountId, email, rev, expires = Date.now() + 3600000, userId = undefined) => ({ type: 'oauth', accountId,
  access: `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId, ...(userId ? { chatgpt_user_id: userId } : {}) }, 'https://api.openai.com/profile': { email }, rev })).toString('base64url')}.sig`, refresh: `fake-${accountId}-${rev}`, expires })
try {
  await mkdir(process.env.YAN_PI_DIR)
  const bundle = join(root, 'host.mjs')
  const auth = join(process.env.YAN_PI_DIR, 'auth.json')
  const counter = join(root, 'rotations')
  const electron = join(root, 'electron.mjs')
  await writeFile(electron, `import { appendFile } from 'node:fs/promises'
    const credential = ${credential}
    const legacyCredential = ${legacyCredential}
    export const session = {}
    export const app = { isPackaged: false, getPath: () => ${JSON.stringify(root)}, getLocale: () => 'zh-CN', getVersion: () => 'fixture' }
    export const net = { fetch: async (_, init) => {
      const name = new URLSearchParams(init.body).get('refresh_token').split('-')[1]
      await appendFile(${JSON.stringify(counter)}, name)
      if (globalThis.slowRefresh) await globalThis.slowRefresh()
      else await new Promise(r => setTimeout(r, 250))
      const fresh = name === 'upacc'
        ? legacyCredential('upacc', 'up@example.com', 2, Date.now() + 3600000, 'user-up')
        : credential(name, 2)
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
  // 磁盘满等持续故障：重试也存不下。刷新令牌已经用掉，恢复后必须补存新令牌，不能拿旧令牌再刷新一次。
  const savedA = await readFile(join(process.env.YAN_DATA_DIR, 'codex-accounts.json'), 'utf8')
  const expiredA = JSON.parse(savedA)
  Object.assign(expiredA.accounts.find(x => x.credential.refresh === credential('A', 2).refresh), { credential: credential('A', 5, 1) })
  await writeFile(join(process.env.YAN_DATA_DIR, 'codex-accounts.json'), JSON.stringify(expiredA))
  await writeFile(auth, JSON.stringify({ [base]: credential('B', 6, 1) }))
  for (const [name, slot, target] of [['B', b, auth], ['A', a, join(process.env.YAN_DATA_DIR, 'codex-accounts.json')]]) {
    const before = await readFile(counter, 'utf8')
    try {
      fs.open = async (path, ...args) => {
        if (String(path).startsWith(target + '.')) throw Object.assign(new Error('fixture disk full'), { code: 'ENOSPC' })
        return open(path, ...args)
      }
      syncBuiltinESMExports()
      await assert.rejects(m.codexAccess(slot))
    } finally {
      fs.open = open
      syncBuiltinESMExports()
    }
    assert.equal((await m.codexAccess(slot)).access, credential(name, 2).access)
    assert.equal(await readFile(counter, 'utf8'), before + name, `${name}：令牌轮换后存不下，恢复后不再用作废的刷新令牌`)
    assert((await readFile(target, 'utf8')).includes(credential(name, 2).refresh), `${name}：恢复后补存新令牌`)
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

  // active 账号轮换升级 key（从无 userId 升级为含 userId）时同步 promoteCodexKey，原槽位与历史会话绑定不失联
  const slotsBeforeUpgrade = await m.codexInstances()
  const countBeforeUpgrade = slotsBeforeUpgrade.size
  await writeFile(auth, JSON.stringify({ [base]: legacyCredential('upacc', 'up@example.com', 1, 1) }))
  await m.captureActiveCodexAccount()
  const afterLegacyLogin = await m.codexInstances()
  const upSlot = [...afterLegacyLogin.entries()].find(([, key]) => key === 'chatgpt:upacc:up@example.com')?.[0]
  assert.ok(upSlot, '旧格式 active 账号分配了槽位')
  const indexSlotsAfterLegacy = JSON.parse(await readFile(index, 'utf8')).slots.length
  const upSession = rpc('up-session')
  await upSession.command('get_state')
  await upSession.command('set_model', { provider: upSlot })
  const refreshedUp = await m.codexAccess(upSlot)
  assert.equal(refreshedUp?.access, legacyCredential('upacc', 'up@example.com', 2, Date.now() + 3600000, 'user-up').access, 'active 账号轮换拿到带 userId 的新令牌')
  const afterActivePromote = await m.codexInstances()
  assert.equal(JSON.parse(await readFile(index, 'utf8')).slots.length, indexSlotsAfterLegacy, 'active 账号 key 升级不增加 codex-bindings 槽位（无残留墓碑）')
  assert.equal(afterActivePromote.size, countBeforeUpgrade + 1, 'active 账号 key 升级不分配重复新槽位')
  assert.equal(afterActivePromote.get(upSlot), 'chatgpt:upacc:user-up', '原槽位就地迁移到新 key')
  const upReloaded = rpc('up-session')
  assert.equal((await upReloaded.command('get_state')).data.model.provider, upSlot, '历史会话仍绑定原槽位')
  assert.equal(await upReloaded.grant(), refreshedUp.access, '历史会话经原槽位仍能拿到新令牌')

  // 外部刷新 auth.json 触发 upsert 升级 key 时，同样同步 promoteCodexKey 不丢原槽位
  await writeFile(auth, JSON.stringify({ [base]: legacyCredential('extacc', 'ext@example.com', 1, Date.now() + 60000) }))
  await m.captureActiveCodexAccount()
  const extSlotsBefore = await m.codexInstances()
  const extSlot = [...extSlotsBefore.entries()].find(([, key]) => key === 'chatgpt:extacc:ext@example.com')?.[0]
  assert.ok(extSlot, '外部刷新测试账号分配了槽位')
  const extSession = rpc('ext-session')
  await extSession.command('get_state')
  await extSession.command('set_model', { provider: extSlot })
  const extFresh = legacyCredential('extacc', 'ext@example.com', 2, Date.now() + 3600000, 'user-ext')
  await writeFile(auth, JSON.stringify({ [base]: extFresh }))
  const extSlotsAfter = await m.codexInstances()
  assert.equal(extSlotsAfter.size, extSlotsBefore.size, 'upsert 升级 key 不分配重复新槽位')
  assert.equal(extSlotsAfter.get(extSlot), 'chatgpt:extacc:user-ext', 'upsert 升级后原槽位迁移到新 key')
  const extReloaded = rpc('ext-session')
  assert.equal((await extReloaded.command('get_state')).data.model.provider, extSlot, '外部刷新后历史会话仍绑定原槽位')
  assert.equal(await extReloaded.grant(), extFresh.access, '外部刷新升级 key 后历史会话绑定不失联')

  // 模拟非 active 账号写完 codex-accounts.json（带 previousKey）后、promoteCodexKey 前断电：重启后能恢复绑定
  const storePath = join(process.env.YAN_DATA_DIR, 'codex-accounts.json')
  await writeFile(auth, JSON.stringify({ [base]: legacyCredential('crashacc', 'crash@example.com', 1, Date.now() + 60000) }))
  await m.captureActiveCodexAccount()
  const crashSlotsBefore = await m.codexInstances()
  const crashSlot = [...crashSlotsBefore.entries()].find(([, key]) => key === 'chatgpt:crashacc:crash@example.com')?.[0]
  assert.ok(crashSlot)
  const storeJson = JSON.parse(await readFile(storePath, 'utf8'))
  const crashEntry = storeJson.accounts.find((entry) => entry.key === 'chatgpt:crashacc:crash@example.com')
  crashEntry.previousKey = crashEntry.key
  crashEntry.key = 'chatgpt:crashacc:user-crash'
  crashEntry.credential = legacyCredential('crashacc', 'crash@example.com', 2, Date.now() + 3600000, 'user-crash')
  await writeFile(storePath, JSON.stringify(storeJson, null, 2))
  await writeFile(auth, JSON.stringify({ [base]: extFresh }))
  const crashSlotsAfter = await m.codexInstances()
  assert.equal(crashSlotsAfter.size, crashSlotsBefore.size, '断电残留 previousKey 重启后不分配重复新槽位')
  assert.equal(crashSlotsAfter.get(crashSlot), 'chatgpt:crashacc:user-crash', '断电残留 previousKey 重启后完成 promoteCodexKey')

  // Item 3 (target-exists)：目标槽位已存在（曾登录并移除过新 key），旧 key 升级后旧槽位会话仍能用到同一个账号
  {
    const targetFresh = legacyCredential('tgtacc', 'tgt@example.com', 2, Date.now() + 3600000, 'user-tgt')
    await writeFile(auth, JSON.stringify({ [base]: targetFresh }))
    const tgtKey = await m.captureActiveCodexAccount()
    const tgtSlots1 = await m.codexInstances()
    const tgtCanonicalSlot = [...tgtSlots1.entries()].find(([, key]) => key === tgtKey)?.[0]
    assert.ok(tgtCanonicalSlot, 'target-exists：目标新 key 先占有一个槽位')
    await m.removeCodexAccount(tgtKey)

    const tgtLegacy = legacyCredential('tgtacc', 'tgt@example.com', 1, Date.now() + 60000)
    await writeFile(auth, JSON.stringify({ [base]: tgtLegacy }))
    await m.captureActiveCodexAccount()
    const tgtSlots2 = await m.codexInstances()
    const tgtOldSlot = [...tgtSlots2.entries()].find(([, key]) => key === 'chatgpt:tgtacc:tgt@example.com')?.[0]
    assert.ok(tgtOldSlot && tgtOldSlot !== tgtCanonicalSlot, 'target-exists：旧格式 key 分配到不同槽位')
    const tgtSession = rpc('tgt-session')
    await tgtSession.command('get_state')
    await tgtSession.command('set_model', { provider: tgtOldSlot })

    // 升级到已存在目标槽位的 key
    await writeFile(auth, JSON.stringify({ [base]: targetFresh }))
    const tgtSlotsAfter = await m.codexInstances()
    assert.ok(tgtSlotsAfter.has(tgtCanonicalSlot), 'target-exists：模型列表仍保留规范槽位且不重复列出')
    assert.equal([...tgtSlotsAfter.values()].filter((k) => k === tgtKey).length, 1, 'target-exists：同一账号在 codexInstances 中只出现一次')
    const tgtReloaded = rpc('tgt-session')
    assert.equal((await tgtReloaded.command('get_state')).data.model.provider, tgtOldSlot, 'target-exists：旧会话仍绑定旧槽位')
    const tgtModels = (await tgtReloaded.command('get_available_models')).data.models.map((x) => x.provider)
    assert.equal(tgtModels.filter((p) => p === tgtCanonicalSlot || p === tgtOldSlot).length, 1, 'target-exists：模型列表里同一账号只出现一次')
    assert.equal((await tgtReloaded.command('set_model', { provider: tgtOldSlot })).success, true, 'target-exists：旧槽位会话继续选择原模型成功')
    assert.equal((await tgtReloaded.command('prompt')).success, true, 'target-exists：旧槽位会话发送消息不报账号不可用')
    assert.equal(await tgtReloaded.grant(), targetFresh.access, 'target-exists：旧槽位会话仍能取到同一账号的新令牌')
    assert.equal((await m.codexAccess(tgtOldSlot))?.access, targetFresh.access, 'target-exists：codexAccess(旧槽位) 正常返回新令牌')

    // 别名槽位参与账号路由与故障转移：旧槽位用尽时能切到其他有额度的账号，不返回 undefined
    const spareSlot = [...tgtSlotsAfter.entries()].find(([, key]) => key !== tgtKey)?.[0]
    assert.ok(spareSlot, 'target-exists：存在另一备用账号槽位')
    const routeOwners = await m.codexInstances(undefined, { includeAliases: true })
    assert.equal(routeOwners.get(tgtOldSlot), tgtKey, 'target-exists：别名表能把旧槽位解析到同一账号 key')
    const routingCards = [
      { key: tgtKey, source: 'yan', provider: base, status: 'ok', switchable: true, windows: [{ used: 100, total: 100 }] },
      { key: tgtSlotsAfter.get(spareSlot), source: 'yan', provider: base, status: 'ok', switchable: true, windows: [{ used: 20, total: 100 }] }
    ]
    assert.equal(m.chooseCodexSlot(tgtSlotsAfter, routingCards, tgtOldSlot, true, routeOwners.get(tgtOldSlot)), spareSlot, 'target-exists：旧槽位耗尽时 chooseCodexSlot 能切到备用账号')
    const selfStillPositiveCards = [
      { key: tgtKey, source: 'yan', provider: base, status: 'ok', switchable: true, windows: [{ used: 10, total: 100 }] },
      { key: tgtSlotsAfter.get(spareSlot), source: 'yan', provider: base, status: 'ok', switchable: true, windows: [{ used: 100, total: 100 }] }
    ]
    assert.equal(m.chooseCodexSlot(tgtSlotsAfter, selfStillPositiveCards, tgtOldSlot, true, routeOwners.get(tgtOldSlot)), undefined, 'target-exists：旧槽位耗尽时绝不把同一账号的规范槽位当成别的账号')

    await m.removeCodexAccount(tgtKey)
    assert.equal(await m.codexAccess(tgtOldSlot), undefined, 'target-exists：移除账号后旧槽位不再误指向任何其他账号')
  }

  // Item 2 (bad-index)：绑定文件损坏时，待迁移的 previousKey 不得挡住列出/切换/移除/裸 provider 取令牌，且保留 previousKey 待恢复后重试
  {
    const badAcc = legacyCredential('badidx', 'badidx@example.com', 1, Date.now() + 3600000, 'user-badidx')
    await writeFile(auth, JSON.stringify({ [base]: badAcc }))
    await m.captureActiveCodexAccount()
    const badSlotsBefore = await m.codexInstances()
    const badSlot = [...badSlotsBefore.entries()].find(([, key]) => key === 'chatgpt:badidx:user-badidx')?.[0]
    assert.ok(badSlot)
    const savedIndex = await readFile(index, 'utf8')
    const rawStore = JSON.parse(await readFile(storePath, 'utf8'))
    const entry = rawStore.accounts.find((item) => item.key === 'chatgpt:badidx:user-badidx')
    entry.previousKey = 'chatgpt:badidx:badidx@example.com'
    await writeFile(storePath, JSON.stringify(rawStore, null, 2))
    await writeFile(index, '{')
    try {
      const listed = await m.listCodexAccounts()
      assert.ok(listed.some((item) => item.key === 'chatgpt:badidx:user-badidx'), 'bad-index：绑定损坏时 listCodexAccounts 仍可用')
      assert.equal((await m.codexAccess(base))?.access, badAcc.access, 'bad-index：绑定损坏时裸 openai-codex 取令牌仍可用')
      assert.equal((await m.switchCodexAccount('chatgpt:badidx:user-badidx')).ok, true, 'bad-index：绑定损坏时 switchCodexAccount 仍可用')
      assert.equal((await m.removeCodexAccount('chatgpt:extacc:user-ext')).ok, true, 'bad-index：绑定损坏时 removeCodexAccount 仍可用')
      await assert.rejects(m.codexInstances(), 'bad-index：真正依赖绑定的 codexInstances 仍报错')
      await assert.rejects(m.codexAccess(badSlot), 'bad-index：真正依赖绑定的编号槽位取令牌仍报错')
      const storeStillPending = JSON.parse(await readFile(storePath, 'utf8'))
      assert.equal(
        storeStillPending.accounts.find((item) => item.key === 'chatgpt:badidx:user-badidx')?.previousKey,
        'chatgpt:badidx:badidx@example.com',
        'bad-index：迁移失败时保留 previousKey 留待恢复后重试'
      )
      assert.equal(await readFile(index, 'utf8'), '{', 'bad-index：不静默重建损坏的绑定文件')
    } finally {
      await writeFile(index, savedIndex)
    }
    // 绑定文件恢复后，previousKey 自动补完迁移并清理
    await m.codexInstances()
    const storeCleared = JSON.parse(await readFile(storePath, 'utf8'))
    assert.equal(storeCleared.accounts.find((item) => item.key === 'chatgpt:badidx:user-badidx')?.previousKey, undefined, 'bad-index：绑定恢复后完成迁移并清理 previousKey')
  }

  await writeFile(index, '{')
  const broken = rpc('right'); await broken.command('get_state')
  assert.equal((await broken.command('prompt')).success, false)
  console.log('双进程主备刷新、匿名绑定、换号、重启、fork、短请求、图片、缺号、旧 pi 和损坏索引通过')
} finally { await rm(root, { recursive: true, force: true }) }

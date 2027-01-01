import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, _compile, { compileInline, tempDir }) => {
  const { RemoteDeviceStore, WebLogin } = await compileInline(`
    export { RemoteDeviceStore } from './src/main/remote-devices'
    export { WebLogin } from './src/main/web-mcp/login'
  `)
  const root = await tempDir()
  let at = Date.now()
  const now = () => at
  const devices = new RemoteDeviceStore(root, now)
  const origin = 'http://127.0.0.1:31001'
  const login = new WebLogin(origin, devices.web, now)
  const verifier = randomBytes(32).toString('base64url')
  const client = { client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata', redirect_uri: 'https://claude.ai/api/mcp/auth_callback', resource: origin + '/claude' }
  const params = { ...client, response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), state: 'a+b' }
  const start = (extra = {}) => login.begin(new URLSearchParams({ ...params, ...extra }))
  const redeem = (code, extra = {}) => login.exchange(new URLSearchParams({ ...client, grant_type: 'authorization_code', code, code_verifier: verifier, ...extra }))
  const renew = (refresh_token, extra = {}) => login.exchange(new URLSearchParams({ client_id: client.client_id, resource: client.resource, grant_type: 'refresh_token', refresh_token, ...extra }))
  const approve = () => {
    const { code } = login.allow()
    const { nonce } = start()
    const url = new URL(login.confirm(nonce, code))
    assert.equal(url.searchParams.get('iss'), origin)
    assert.equal(url.searchParams.get('state'), 'a+b')
    assert.equal(login.confirm(nonce, code), null)
    return url.searchParams.get('code')
  }
  assert.equal(start(), null)
  const phone = devices.startPairing()
  const { code } = login.allow()
  for (const extra of [{ client_id: 'https://example.invalid' }, { redirect_uri: client.redirect_uri + '?x' }, { code_challenge_method: 'plain' }, { resource: origin + '/chatgpt' }]) assert.equal(start(extra), null)
  const duplicated = new URLSearchParams(params)
  duplicated.append('client_id', params.client_id)
  assert.equal(login.begin(duplicated), null)
  assert.equal(start({ audience: origin + '/chatgpt' }), null)
  const { nonce } = start()
  const wrong = code === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i++) assert.equal(login.confirm(nonce, wrong), null)
  assert.equal(login.confirm(nonce, code), null)
  const next = login.allow()
  const flow = start()
  assert.equal((await devices.pair(phone.code, 'phone')).ok, true)
  at += 300_000
  assert.equal(login.confirm(flow.nonce, next.code), null)
  ok(true, '默认不登录、回调和客户端严格绑定、错五次与过期作废，手机配对相互独立')
  for (const extra of [{ code_verifier: 'z'.repeat(43) }, { resource: origin + '/chatgpt' }, { redirect_uri: 'https://example.invalid' }]) assert.equal(await redeem(approve(), extra), null)
  const grant = approve()
  const first = await redeem(grant)
  assert.equal(await redeem(grant), null)
  const valid = token => devices.web.authenticate(token, client.resource)
  assert.ok(await valid(first.access_token))
  assert.equal(await devices.authenticate(first.access_token), null)
  assert.equal(await devices.web.authenticate(first.access_token, origin + '/chatgpt'), null)
  const disk = await readFile(join(root, 'web-mcp-devices.json'), 'utf8')
  for (const secret of [grant, first.access_token, first.refresh_token, verifier]) assert.ok(!disk.includes(secret))
  assert.ok(await new RemoteDeviceStore(root, now).web.authenticate(first.access_token, client.resource))
  at += 3600_000
  assert.equal(await valid(first.access_token), null)
  assert.equal(await renew(first.refresh_token, { resource: origin + '/chatgpt' }), null)
  const second = await renew(first.refresh_token)
  const third = await renew(second.refresh_token)
  assert.ok(await valid(third.access_token))
  assert.equal(await renew(first.refresh_token), null)
  assert.equal(await valid(third.access_token), null)
  assert.equal(await renew(third.refresh_token), null)
  ok(true, 'PKCE、单次兑换、哈希落盘、受众隔离、访问过期和跨代重放撤销')
  const race = await redeem(approve())
  const results = (await Promise.all([renew(race.refresh_token), renew(race.refresh_token)])).filter(Boolean)
  assert.equal(results.length, 1)
  assert.equal(await valid(results[0].access_token), null)
  const another = await redeem(approve())
  const device = (await devices.web.list())[0]
  assert.ok(await devices.revoke(device.id))
  assert.equal(await valid(another.access_token), null)
  const idle = await redeem(approve())
  at += 30 * 86400_000
  assert.equal(await renew(idle.refresh_token), null)
  ok(true, '并发续签重放、单设备撤销和 30 天闲置过期')
})

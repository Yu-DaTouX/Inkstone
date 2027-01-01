import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

await runSuite(import.meta.url, async (ok, _compile, { compileInline, tempDir }) => {
  const { RemoteAccess } = await compileInline(`export { RemoteAccess } from './src/main/remote-access'`, { electron: true })
  const logs = []
  const session = { id: 's', projectId: 'project', title: 'shared-title' }
  let delayed
  const host = {
    snapshot: assert.fail,
    sessions: async () => ({ ok: true, data: { projects: [{ id: 'project', name: 'Test' }], sessions: [session] } }),
    history: async () => { if (delayed) await delayed(); return { ok: true, data: { session, messages: [{ role: 'assistant', text: 'inside' }] } } },
    command: assert.fail
  }
  const access = new RemoteAccess(await tempDir(), host, value => logs.push(value))
  try {
    const web = access.webMcp
    assert.equal(web.origin, null)
    assert.throws(() => web.allowLogin())
    await assert.rejects(web.enable('pipe'))
    const base = await web.enable()
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
    const post = (path, values, origin) => fetch(base + path, { method: 'POST', redirect: 'manual', body: new URLSearchParams(values), headers: origin ? { Origin: origin } : {} })
    const resource = base + '/claude'
    const client = { resource, client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata', redirect_uri: 'https://claude.ai/api/mcp/auth_callback' }
    const verifier = randomBytes(48).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const authorize = (extra = {}) => fetch(base + '/authorize?' + new URLSearchParams({ ...client, response_type: 'code', code_challenge_method: 'S256', code_challenge: challenge, state: 'state', ...extra }))
    const send = (token, name = 'inkstone_overview', args = {}, url = resource) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
    const unauth = await send()
    assert.equal(unauth.status, 401)
    assert.ok(unauth.headers.get('www-authenticate').includes(base + '/.well-known/oauth-protected-resource/claude'))
    assert.equal((await (await fetch(base + '/.well-known/oauth-protected-resource/claude')).json()).resource, resource)
    const meta = await (await fetch(base + '/.well-known/oauth-authorization-server')).json()
    assert.ok(meta.client_id_metadata_document_supported && meta.authorization_response_iss_parameter_supported && !meta.registration_endpoint)
    assert.equal((await fetch(base + '/register')).status, 404)
    assert.equal((await fetch(base + '/remote/v1/events')).status, 404)
    assert.equal((await authorize()).status, 403)
    assert.equal((await post('/token', {}, 'https://example.invalid')).status, 403)
    const wrongHost = await new Promise((resolve, reject) => request(resource, { headers: { Host: 'example.invalid' } }, res => { res.resume(); resolve(res.statusCode) }).on('error', reject).end())
    assert.equal(wrongHost, 403)
    assert.equal((await post('/token', { data: 'a'.repeat(100000) })).status, 413)
    const chunked = await new Promise((resolve, reject) => {
      const req = request(base + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, res => { res.resume(); resolve(res.statusCode) })
      req.on('error', reject)
      req.write('x'.repeat(40_000))
      req.end('y'.repeat(40_000))
    })
    assert.equal(chunked, 413)
    ok(true, '默认关闭、仅环回、发现端点、无令牌、Host/Origin、超限请求、非网关路径')
    const secrets = []
    const signIn = async () => {
      const { code } = web.allowLogin()
      secrets.push(code)
      assert.equal((await authorize({ redirect_uri: client.redirect_uri + '/other' })).status, 403)
      const page = await authorize()
      const html = await page.text()
      assert.match(html, /Claude/)
      assert.ok(html.includes(client.redirect_uri) && !html.includes(code))
      const nonce = html.match(/name="nonce" value="([\w-]+)"/)[1]
      for (const origin of [undefined, 'null', 'https://example.invalid']) {
        assert.equal((await post('/login', { code, nonce }, origin)).status, 403)
      }
      // 同源表单导航的 POST 遇到 no-referrer 时，浏览器会把 Origin 序列化为 null。
      const policy = page.headers.get('referrer-policy')
      const formOrigin = policy === 'no-referrer' ? 'null' : new URL(page.url).origin
      const response = await post('/login', { code, nonce }, formOrigin)
      assert.equal(response.status, 303)
      assert.equal(policy, 'same-origin')
      const formAction = page.headers.get('content-security-policy').split(';').map(s => s.trim()).find(s => s.startsWith('form-action '))
      assert.deepEqual(formAction?.split(/\s+/).slice(1).sort(), ["'self'", 'https://chatgpt.com/connector_platform_oauth_redirect', client.redirect_uri])
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
      const callback = new URL(response.headers.get('location'))
      assert.equal(callback.origin + callback.pathname, client.redirect_uri)
      assert.deepEqual([...callback.searchParams.keys()].sort(), ['code', 'iss', 'state'])
      assert.equal(callback.searchParams.get('iss'), base)
      assert.equal(callback.searchParams.get('state'), 'state')
      assert.equal(callback.hash, '')
      assert.ok(!callback.href.includes(nonce) && callback.searchParams.get('code') !== code)
      const grant = callback.searchParams.get('code')
      secrets.push(grant)
      const tokens = await (await post('/token', { ...client, code: grant, code_verifier: verifier, grant_type: 'authorization_code' })).json()
      assert.ok(tokens.access_token && tokens.refresh_token)
      secrets.push(tokens.access_token, tokens.refresh_token)
      return { tokens, formOrigin }
    }
    const { tokens: first } = await signIn()
    assert.equal((await fetch(resource, { method: 'POST', body: '[{},{}]', headers: { Authorization: 'Bearer ' + first.access_token, 'Content-Type': 'application/json' } })).status, 400)
    assert.equal((await send(first.access_token, undefined, {}, base + '/chatgpt')).status, 401)
    const mcp = new Client({ name: 'fixture', version: '1' })
    try {
      await mcp.connect(new StreamableHTTPClientTransport(new URL(resource), { requestInit: { headers: { Authorization: 'Bearer ' + first.access_token } } }))
      assert.equal((await mcp.listTools()).tools.length, 5)
      const use = async () => JSON.stringify(await mcp.callTool({ name: 'inkstone_overview', arguments: {} }))
      assert.doesNotMatch(await use(), /shared-title/)
      web.setProjects(['project'])
      assert.match(await use(), /shared-title/)
      assert.ok((await mcp.callTool({ name: 'inkstone_send', arguments: { text: 'no' } })).isError)
    } finally { await mcp.close() }
    ok(true, '官方回调、模拟授权、SDK 客户端握手、只读列表、项目开关与直接写入拒绝')
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    delayed = () => { entered.resolve(); return release.promise }
    const inflight = send(first.access_token, 'inkstone_history', { session_id: 's' })
    await entered.promise
    web.setProjects([])
    release.resolve()
    assert.doesNotMatch(await (await inflight).text(), /inside|shared-title/)
    const device = (await access.devices.web.list())[0]
    assert.equal(await access.revoke(device.id), true)
    assert.equal((await send(first.access_token)).status, 401)
    const { tokens: second, formOrigin } = await signIn()
    for (let i = 0; i < 24; i++) await post('/login', { nonce: 'x', code: '0' }, formOrigin)
    assert.equal((await post('/login', {}, formOrigin)).status, 429)
    await web.disable()
    assert.equal(web.origin, null)
    await assert.rejects(fetch(base + '/.well-known/oauth-authorization-server'))
    assert.equal(await web.enable(Number(new URL(base).port)), base)
    assert.equal((await send(second.access_token)).status, 401)
    assert.equal((await post('/token', { resource, client_id: client.client_id, grant_type: 'refresh_token', refresh_token: second.refresh_token })).status, 400)
    assert.ok(secrets.every(secret => !logs.join('').includes(secret)))
    ok(true, '收回项目覆盖在途请求，撤销和关停立即失效，关停释放端口，重开不复活旧令牌，限频且日志不含凭证')
  } finally { await access.stop() }
})

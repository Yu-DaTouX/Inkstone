import './lib/test-isolate.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

// 在浏览器里登录要几分钟，期间正在跑的会话可能刚好刷新了旧账号的令牌；登录完成时要先把旧账号的最新令牌存好再换
await runSuite(import.meta.url, async (ok, _, { compileInline, tempDir, withEnv }) => {
  const dir = await tempDir(), auth = join(dir, 'pi', 'auth.json')
  await mkdir(join(dir, 'pi'))
  await mkdir(join(dir, 'runtime', 'chunks'), { recursive: true })
  await writeFile(join(dir, 'runtime', 'chunks', 'anthropic.js'), 'export const anthropicOAuth = { login: () => globalThis.__duringLogin() }')
  await withEnv({ YAN_DATA_DIR: join(dir, 'data'), YAN_PI_DIR: join(dir, 'pi') }, async () => {
    const m = await compileInline(`
      export { net } from 'electron'
      export { startOAuthLogin } from './src/main/oauth-providers'
      export { captureActiveOAuthAccount, listOAuthAccounts, switchOAuthAccount } from './src/main/oauth-accounts'
    `, { electron: true })
    const credential = (name) => ({ type: 'oauth', access: `${name}-access`, refresh: `${name}-refresh`, expires: Date.now() + 3600_000 })
    m.net.fetch = async (url, init) => Response.json({ account: { uuid: init.headers.Authorization.includes('new') ? 'new' : 'old' }, organization: { uuid: 'o' } })
    const login = () => m.startOAuthLogin({ provider: 'anthropic', piEntry: join(dir, 'runtime', 'cli.js'), send() {} })
    const read = async () => JSON.parse(await readFile(auth, 'utf8')).anthropic
    await writeFile(auth, JSON.stringify({ anthropic: credential('old-1') }))
    const old = await m.captureActiveOAuthAccount('anthropic')
    globalThis.__duringLogin = async () => {
      await writeFile(auth, JSON.stringify({ anthropic: credential('old-2') }))
      return credential('new-1')
    }
    ok((await login()).ok && (await read()).refresh === 'new-1-refresh', '登录后当前账号是新账号')
    const accounts = (await m.listOAuthAccounts()).anthropic
    ok(accounts.length === 2 && accounts.find(row => row.active).key !== old.key, '两个账号都在，各一条', JSON.stringify(accounts))
    await m.switchOAuthAccount('anthropic', old.key)
    ok((await read()).refresh === 'old-2-refresh', '登录期间旧账号刷新过令牌，切回去用的是最新令牌而不是已作废的', (await read()).refresh)
  })
  delete globalThis.__duringLogin
})

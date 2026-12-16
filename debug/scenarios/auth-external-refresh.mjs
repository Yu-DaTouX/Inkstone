import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { description: '凭证在设置页以外被改（自动换号、续期令牌、终端登录）：设置页、服务计数和模型列表自动更新；只写合成凭证，不发模型请求' }

const cred = (n) => ({ type: 'oauth', access: `fake-access-${n}`, refresh: `fake-refresh-${n}`, expires: Date.now() + 86_400_000 })

export default async function run({ cdp, check, waitFor, until, shot, box }) {
  await waitFor('s.conn === "ready"', 60_000)
  const authFile = join(box.piDir, 'auth.json')
  const readAuth = () => { try { return JSON.parse(readFileSync(authFile, 'utf8')) } catch { return {} } }
  const writeAuth = (data) => writeFileSync(authFile, JSON.stringify(data, null, 2))

  writeAuth({ ...readAuth(), anthropic: cred('A') })
  writeFileSync(join(box.dataDir, 'oauth-accounts.json'), JSON.stringify({ version: 1, providers: { anthropic: [
    { key: 'oauth:anthropic:a', identity: 'anthropic:x:a', label: '账号 A', credential: cred('A') },
    { key: 'oauth:anthropic:b', identity: 'anthropic:x:b', label: '账号 B', credential: cred('B') }
  ] } }))

  await cdp.evaluate('window.__yanStore.getState().openSettings()')
  await waitFor('!!document.querySelector("[data-testid=v3-settings-nav-models]")')
  await cdp.evaluate('document.querySelector("[data-testid=v3-settings-nav-models]").click()')
  await waitFor('!!document.querySelector("[data-testid=ms-anthropic-use]")', 15_000)

  const active = 'document.querySelector("[data-testid=ms-anthropic-accounts] li[data-active=\\"1\\"]")?.textContent ?? ""'
  const count = 'document.querySelector("[data-testid=ms-status-count]")?.textContent ?? ""'
  const anthropicModels = 's.models.filter((m) => m.provider === "anthropic").length'
  const openrouterModels = 's.models.filter((m) => m.provider === "openrouter").length'
  const ev = (expr) => cdp.evaluate(`((s) => (${expr}))(window.__yanStore.getState())`)
  check("启动后在别处加的订阅登录，模型自动出现", await until(`${anthropicModels} > 0`, 15_000))
  const countBefore = await cdp.evaluate(count)

  await cdp.evaluate('document.querySelector("[data-testid=ms-anthropic-use]").click()')
  await waitFor(`(${active}).includes("账号 B")`, 10_000)
  check('在设置页里换到账号 B，当前账号随即更新', true)
  await cdp.evaluate('document.querySelector("[data-testid=ms-anthropic-accounts]").scrollIntoView({ block: "center" })')
  await shot('switched-in-page')

  // 模拟自动换号或另一个窗口换号：直接改 auth.json
  writeAuth({ ...readAuth(), anthropic: cred('A') })
  const switched = await until(`(${active}).includes("账号 A")`, 8_000)
  check('别处把账号换回 A，设置页自动显示 A 为当前账号', switched, await cdp.evaluate(active))
  await shot('switched-elsewhere')

  // 模拟终端里登出：去掉 anthropic
  const { anthropic: _drop, ...rest } = readAuth()
  writeAuth(rest)
  const gone = await until(`(${count}) !== ${JSON.stringify(countBefore)} && ${anthropicModels} === 0`, 30_000)
  check('别处删掉订阅登录，服务计数和模型列表都跟着更新', gone, `${await cdp.evaluate(count)} / ${await ev(anthropicModels)}`)

  // 模拟终端里 /login 或别的工具加了 Key
  writeAuth({ ...readAuth(), openrouter: { type: 'api_key', key: 'ONLY_SYNTHETIC_FIXTURE' } })
  const added = await until(`${openrouterModels} > 0 && (${count}) === ${JSON.stringify(countBefore)}`, 30_000)
  check('别处新加 Key，服务计数和对应模型自动出现', added, String(await ev(openrouterModels)))
  await cdp.evaluate('document.querySelector("[data-testid=ms-status-count]").scrollIntoView({ block: "center" })')
  await shot('added-elsewhere')
}

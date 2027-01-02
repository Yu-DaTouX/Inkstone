import './lib/test-isolate.mjs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

// 绑定文件偶尔读写失败一次（杀软占用、句柄用尽）只能影响那一次，不能让会话一直报「账号不可用」
await runSuite(import.meta.url, async (ok, _, { compileInline, tempDir, withEnv }) => {
  const dir = await tempDir(), base = 'openai-codex'
  await mkdir(join(dir, 'pi'))
  const credential = name => ({ type: 'oauth', accountId: name, refresh: `fake-${name}`, expires: Date.now() + 3600_000,
    access: `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: name, chatgpt_user_id: name } })).toString('base64url')}.sig` })
  await withEnv({ YAN_DATA_DIR: join(dir, 'data'), YAN_PI_DIR: join(dir, 'pi') }, async () => {
    const m = await compileInline(`
      export { CodexRpc } from './src/main/codex-rpc'
      export { captureActiveCodexAccount, codexInstances } from './src/main/codex-accounts'
    `, { electron: true })
    for (const name of ['A', 'B']) {
      await writeFile(join(dir, 'pi', 'auth.json'), JSON.stringify({ [base]: credential(name) }))
      await m.captureActiveCodexAccount()
    }
    const [a, b] = (await m.codexInstances()).keys()
    const session = (id, provider = base) => {
      const bridge = new m.CodexRpc([], true)
      let prompts = 0
      const command = (type, body = {}) => bridge.command(type, body, async payload => {
        if (type === 'prompt') prompts++
        if (type === 'set_model') provider = payload.provider
        return { type: 'response', command: type, success: true, data: { sessionId: id, hostCodex: true, model: { id: 'm', provider } } }
      })
      return { bridge, command, provider: async () => (await command('get_state')).data.model.provider, sent: () => prompts, grant: () => bridge.grant({ sessionId: id }) }
    }
    const failOnce = async (name, match, code, run, times = 1) => {
      const original = fs[name]
      let failed = 0
      fs[name] = async (path, ...args) => {
        if (match(String(path)) && failed < times && ++failed) throw Object.assign(new Error('fixture'), { code })
        return original(path, ...args)
      }
      syncBuiltinESMExports()
      try { await run() } finally { fs[name] = original; syncBuiltinESMExports() }
      ok(failed === times, `已注入 ${name} 故障`)
    }
    const index = path => path.endsWith('codex-bindings.json')

    const bound = session('bound')
    await bound.provider()
    await bound.command('set_model', { provider: a })
    const reopened = session('bound')
    let shown
    await failOnce('readFile', index, 'EBUSY', async () => { shown = await reopened.provider() })
    ok(shown === a, '读失败一次时状态里仍是绑定的账号，不会被当成换了服务商而取消额度等待', shown)
    const locked = session('bound')
    await failOnce('readFile', index, 'EBUSY', () => locked.provider(), 2)
    ok((await locked.command('prompt')).success && await locked.grant() === credential('A').access, '连续读失败两次，下次发送前再读并恢复')
    ok((await reopened.command('prompt')).success && reopened.sent() === 1, '打开会话时绑定文件读失败一次，之后照常发送')
    ok(await reopened.provider() === a && await reopened.grant() === credential('A').access, '恢复后仍是原来绑定的账号，不落到当前主号')

    const claude = session('claude', 'anthropic')
    await failOnce('readFile', index, 'EBUSY', () => claude.provider(), 2)
    ok((await claude.command('prompt')).success, '同样的读失败不让 Claude 会话报 ChatGPT 账号不可用')

    const moving = session('bound')
    await moving.provider()
    let error
    await failOnce('open', path => path.includes('codex-bindings.json.'), 'EIO', () => moving.command('set_model', { provider: b }).catch(e => { error = e }))
    ok(!!error, '换号写盘失败要报错')
    ok((await moving.command('prompt')).success && await moving.provider() === a && await moving.grant() === credential('A').access, '换号写盘失败后会话留在原账号，仍能发送')
    ok((await moving.command('set_model', { provider: b })).success && await session('bound').provider() === b, '再换一次成功并记住')

    const fresh = session('fresh', 'anthropic')
    await fresh.provider()
    await failOnce('open', path => path.includes('codex-bindings.json.'), 'EIO', () => fresh.command('set_model', { provider: a }).catch(() => {}))
    ok(!(await fresh.command('prompt')).success && !fresh.sent(), '没绑过账号的会话选号失败后不猜账号，要用户重选')

    await writeFile(join(dir, 'data', 'codex-bindings.json'), '{')
    const broken = session('bound')
    await broken.provider()
    ok(!(await broken.command('prompt')).success && !broken.sent(), '绑定文件真的损坏时仍拒绝发送')
  })
})

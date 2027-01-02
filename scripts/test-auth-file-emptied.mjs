import './lib/test-isolate.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

// pi 写 auth.json 是先清空再写，磁盘满时会留下空文件；空文件里没有可保护的内容，不能因此拒绝一切账号操作
await runSuite(import.meta.url, async (ok, _, { compileInline, tempDir, withEnv }) => {
  const dir = await tempDir(), auth = join(dir, 'pi', 'auth.json')
  await mkdir(join(dir, 'pi'))
  await withEnv({ YAN_DATA_DIR: join(dir, 'data'), YAN_PI_DIR: join(dir, 'pi') }, async () => {
    const m = await compileInline(`
      export { captureActiveCodexAccount, codexAccess, codexInstances, installCodexLogin } from './src/main/codex-accounts'
      export { addApiKey, listApiKeyPools } from './src/main/api-key-pool'
      export { readAuth } from './src/main/credentials'
    `, { electron: true })
    const credential = name => ({ type: 'oauth', accountId: name, refresh: `fake-${name}`, expires: Date.now() + 3600_000,
      access: `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: name, chatgpt_user_id: name } })).toString('base64url')}.sig` })
    for (const name of ['A', 'B']) {
      await writeFile(auth, JSON.stringify({ 'openai-codex': credential(name) }))
      await m.captureActiveCodexAccount()
    }
    const slots = [...(await m.codexInstances()).keys()]
    await writeFile(auth, '')
    const access = await Promise.all(slots.map(slot => m.codexAccess(slot).then(value => value?.access, error => String(error))))
    ok(access.join() === [credential('A').access, credential('B').access].join(), 'auth.json 被清空后，两个 ChatGPT 账号仍可用', JSON.stringify(access))
    const added = await m.addApiKey('deepseek', 'sk-new')
    ok(added.ok && JSON.parse(await readFile(auth, 'utf8')).deepseek.key === 'sk-new', '能重新填 Key', JSON.stringify(added))
    await writeFile(auth, '')
    await m.installCodexLogin(credential('C'), new AbortController().signal)
    ok(JSON.parse(await readFile(auth, 'utf8'))['openai-codex'].refresh === 'fake-C', '能重新登录')

    await writeFile(auth, '')
    const reading = m.readAuth()
    setTimeout(() => void writeFile(auth, '{"deepseek":{"type":"api_key","key":"sk-kept"}}'), 50)
    ok((await reading).deepseek?.key === 'sk-kept', '恰好读到 pi 正在写的瞬间时重读，不当成没有凭证')
    await writeFile(auth, '{"deepseek":')
    ok(!(await m.addApiKey('deepseek', 'sk-other')).ok && await readFile(auth, 'utf8') === '{"deepseek":', '写了一半的文件仍拒绝覆盖')
  })
})

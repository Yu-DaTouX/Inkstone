import './lib/test-isolate.mjs'
import { mkdtemp, readdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

export async function runApiKeyPoolTests(ok) {
  const dir = await mkdtemp(join(tmpdir(), 'yan-keypool-'))
  const piDir = join(dir, 'pi')
  const yanDir = join(dir, 'yan')
  const prev = { pi: process.env.YAN_PI_DIR, yan: process.env.YAN_DATA_DIR }
  process.env.YAN_PI_DIR = piDir
  process.env.YAN_DATA_DIR = yanDir
  try {
    const { build } = await import('../node_modules/esbuild/lib/main.js')
    await build({ entryPoints: ['src/main/api-key-pool.ts'], outfile: 'out/test/api-key-pool.mjs', bundle: true, format: 'esm', platform: 'node', logLevel: 'silent', external: ['electron'] })
    const pool = await import(pathToFileURL(fileURLToPath(new URL('../out/test/api-key-pool.mjs', import.meta.url))).href + `?t=${Date.now()}`)
    const authPath = join(piDir, 'auth.json')
    const storePath = join(yanDir, 'api-keys.json')
    const auth = async () => JSON.parse(await readFile(authPath, 'utf8'))
    const store = async () => JSON.parse(await readFile(storePath, 'utf8'))

    const { mkdir } = await import('node:fs/promises')
    await mkdir(piDir, { recursive: true })
    await writeFile(authPath, JSON.stringify({ deepseek: { type: 'api_key', key: 'sk-old-1111' }, anthropic: { type: 'oauth', access: 'a', refresh: 'r', expires: 1 } }))

    let pools = await pool.listApiKeyPools()
    ok(pools.deepseek?.length === 1 && pools.deepseek[0].active && pools.deepseek[0].id === 'current', '已有 key 自动显示为当前项（尚未入库）', JSON.stringify(pools.deepseek))
    ok(!pools.anthropic, 'OAuth 凭证不进 key 列表')
    ok(!JSON.stringify(pools).includes('sk-old-1111'), '列表只给打码后的 key', JSON.stringify(pools))
    ok(pools.deepseek[0].masked === 'sk-…1111', '打码格式：前 3 位 + 后 4 位', pools.deepseek[0].masked)

    ok((await pool.addApiKey('deepseek', '  sk-new-2222  ', '公司')).ok, '添加第二个 key')
    ok((await auth()).deepseek.key === 'sk-new-2222', '新 key 写入 auth.json 成为当前项')
    ok((await auth()).anthropic?.type === 'oauth', '不动其他供应商的凭证')
    let saved = (await store()).providers.deepseek
    ok(saved.length === 2 && saved[0].key === 'sk-old-1111' && saved[0].label === 'Key 1' && saved[1].label === '公司', '旧 key 先入库再添加新 key，备注正确', JSON.stringify(saved.map((k) => k.label)))

    pools = await pool.listApiKeyPools()
    const old = pools.deepseek.find((k) => k.label === 'Key 1')
    ok(pools.deepseek.filter((k) => k.active).length === 1 && !old.active, '同一时间只有一个当前项')

    ok(!(await pool.removeApiKey('deepseek', 'missing')).ok, '不能误删不存在的 key')

    ok((await pool.switchApiKey('deepseek', old.id)).ok, '切换回旧 key')
    ok((await auth()).deepseek.key === 'sk-old-1111', '切换后 auth.json 写入旧 key')

    ok((await pool.addApiKey('deepseek', 'sk-new-2222')).ok && (await store()).providers.deepseek.length === 2, '重复添加同一个 key 不会新增条目')
    ok((await auth()).deepseek.key === 'sk-new-2222', '重复添加的 key 变为当前项')

    ok((await pool.renameApiKey('deepseek', old.id, '  个人  ')).ok && (await store()).providers.deepseek[0].label === '个人', '改备注并去掉首尾空格')
    ok(!(await pool.renameApiKey('deepseek', old.id, '   ')).ok, '空备注被拒绝')

    const other = (await pool.listApiKeyPools()).deepseek.find((k) => !k.active)
    ok((await pool.removeApiKey('deepseek', other.id)).ok && (await store()).providers.deepseek.length === 1, '删除未使用的 key')
    ok((await auth()).deepseek.key === 'sk-new-2222', '删除备用 key 不影响当前 key')

    ok(!(await pool.switchApiKey('deepseek', 'nope')).ok, '切换到不存在的 key 返回错误')
    ok(!(await pool.addApiKey('../x', 'k')).ok, '非法供应商名被拒绝')
    ok(!(await pool.addApiKey('deepseek', '   ')).ok, '空 key 被拒绝')

    await writeFile(authPath, JSON.stringify({ xai: { type: 'api_key', key: 'xai-key-3333' } }))
    ok((await pool.renameApiKey('xai', 'current', '主账号')).ok, '给未入库的当前 key 改备注会先入库')
    ok((await store()).providers.xai?.[0]?.label === '主账号', '入库后备注保存正确')

    await writeFile(authPath, JSON.stringify({ xai: { type: 'oauth', access: 'a', refresh: 'r', expires: 1 } }))
    const blocked = await pool.addApiKey('xai', 'xai-new-4444')
    ok(!blocked.ok && /订阅/.test(blocked.error ?? ''), '同一 ID 下已有订阅登录时拒绝添加 API key', blocked.error)
    ok((await auth()).xai.type === 'oauth', '订阅登录凭证没有被覆盖')
    ok(!(await pool.switchApiKey('xai', (await store()).providers.xai[0].id)).ok && (await auth()).xai.type === 'oauth', '已有订阅登录时也拒绝切换')

    const preservedOAuth = (await auth()).xai
    ok((await pool.switchApiKey('xai', (await store()).providers.xai[0].id, preservedOAuth)).ok, '订阅凭证已安全保存后，允许显式切换回 API key')
    await writeFile(authPath, JSON.stringify({ xai: { ...preservedOAuth, refresh: 'new-refresh' } }))
    ok(!(await pool.addApiKey('xai', 'key-stale', undefined, preservedOAuth)).ok, '备份后订阅令牌发生变化时拒绝覆盖，避免并发丢失登录')
    ok((await pool.addApiKey('xai', 'key-next', 'API', (await auth()).xai)).ok, '安全备份当前订阅后允许添加 API key')

    await writeFile(authPath, JSON.stringify({ openai: { type: 'api_key', key: 'external-first' } }))
    ok((await pool.captureActiveApiKey('openai')).ok && (await store()).providers.openai[0].key === 'external-first', '开始订阅登录前可持久化外部配置的当前 key')
    await pool.addApiKey('openai', 'saved-second')
    await writeFile(authPath, JSON.stringify({ openai: { type: 'api_key', key: 'external-third' } }))
    await pool.switchApiKey('openai', (await store()).providers.openai[0].id)
    ok((await store()).providers.openai.some((k) => k.key === 'external-third'), '切换到已保存的 key 前保留后来外部配置的新 key')
    pools = await pool.listApiKeyPools()
    const deletedActive = await pool.removeApiKey('openai', pools.openai.find((k) => k.active).id)
    ok(deletedActive.ok && deletedActive.wasActive && !(await auth()).openai, '允许删除当前 key，同时只清理它自己的登录槽')
    ok((await pool.listApiKeyPools()).openai.length === 2, '删除当前 key 不会删除其他已保存的 key')
    await writeFile(authPath, JSON.stringify({ google: { type: 'api_key', key: 'single-external-key' } }))
    const deletedVirtual = await pool.removeApiKey('google', 'current')
    ok(deletedVirtual.ok && deletedVirtual.wasActive && !(await auth()).google, '只有一个外部 key、尚未入库时也支持单独删除')

    for (const provider of ['anthropic', 'google', 'groq', 'mistral', 'together', 'fireworks', 'nvidia', 'openrouter', 'commandcode', 'kimi-coding', 'minimax-cn', 'qwen-token-plan-cn', 'volcengine-ark', 'zai-coding-cn']) {
      ok((await pool.addApiKey(provider, `${provider}-key-a`)).ok && (await pool.addApiKey(provider, `${provider}-key-b`)).ok, `${provider} 支持保存多个 key`)
      const rows = (await pool.listApiKeyPools())[provider]
      ok(rows.length >= 2 && rows.filter((k) => k.active).length === 1, `${provider} 的 key 独立列出且只有一个当前项`)
    }

    ok((await pool.clearApiKeys('deepseek')).ok && !(await store()).providers.deepseek, '移除供应商时清空它的 key 列表')

    const start = 1_000_000
    pool.resetApiKeyFailoverForTest()
    await pool.addApiKey('moonshot', 'sk-aaa-1111', 'A')
    await pool.addApiKey('moonshot', 'sk-bbb-2222', 'B')
    await pool.addApiKey('moonshot', 'sk-ccc-3333', 'C')
    await pool.switchApiKey('moonshot', (await pool.listApiKeyPools()).moonshot.find((k) => k.label === 'A').id)
    const first = await pool.failoverApiKey('moonshot', start)
    ok(first?.switched && first.from === 'A' && first.to === 'B' && (await auth()).moonshot.key === 'sk-bbb-2222', '切到下一个 Key', JSON.stringify(first))
    ok(!JSON.stringify(first).includes('sk-'), '结果里只有备注，没有 Key 原文')
    const again = await pool.failoverApiKey('moonshot', start + 5_000)
    ok(again && !again.switched && (await auth()).moonshot.key === 'sk-bbb-2222', '刚切过时别的会话的同一批失败不再多切一次', JSON.stringify(again))
    const second = await pool.failoverApiKey('moonshot', start + 40_000)
    ok(second?.to === 'C' && (await auth()).moonshot.key === 'sk-ccc-3333', '新 Key 也失败时跳过已失败的，切到下一个', JSON.stringify(second))
    const none = await pool.failoverApiKey('moonshot', start + 80_000)
    ok(none === null && (await auth()).moonshot.key === 'sk-ccc-3333', '都失败后不再切，也不来回换', JSON.stringify(none))
    const later = await pool.failoverApiKey('moonshot', start + 40_000 + 11 * 60_000)
    ok(later?.switched === true, '失败记录过期后可以再试', JSON.stringify(later))
    await writeFile(authPath, JSON.stringify({ ...(await auth()), solo: { type: 'api_key', key: 'sk-solo-9999' }, sub: { type: 'oauth', access: 'a', refresh: 'r' } }))
    ok((await pool.failoverApiKey('solo', start)) === null, '只有一个 Key 时不切')
    ok((await pool.failoverApiKey('sub', start)) === null && (await auth()).sub.type === 'oauth', '订阅登录不切')
    ok((await pool.failoverApiKey('../bad', start)) === null, '无效的服务商名不处理')

    await build({ entryPoints: ['src/shared/model-errors.ts'], outfile: 'out/test/model-errors-failover.mjs', bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' })
    const errors = await import(pathToFileURL(fileURLToPath(new URL('../out/test/model-errors-failover.mjs', import.meta.url))).href + `?t=${Date.now()}`)
    for (const text of ['401 Incorrect API key provided', 'Unauthorized', 'invalid_api_key', '402 insufficient balance', 'You exceeded your current quota, please check your plan and billing details', '429 You exceeded your current quota, please check your plan and billing details.', '429 insufficient_quota']) ok(errors.apiKeyLooksUnusable(text), `Key 不可用：${text}`)
    for (const text of ['429 Too Many Requests', 'rate limit exceeded', '429 Rate limit reached for gpt-4o on requests per min (RPM) rate_limit_exceeded', '403 insufficient permissions for this model', '502 Bad Gateway', 'connection reset', '']) ok(!errors.apiKeyLooksUnusable(text), `不切 Key：${text}`)

    const damaged = { id: 'preserve', key: 'fixture-only', label: null }
    await writeFile(storePath, JSON.stringify({ version: 1, providers: { example: [damaged] } }))
    await pool.addApiKey('deepseek', 'fixture-for-other-provider').catch(() => undefined)
    ok((await store()).providers.example?.some(row => row.id === damaged.id && row.key === damaged.key),
      '单条备注损坏不能使其他供应商的写入删掉仍可恢复的 key')

    const partial = JSON.stringify({ version: 1, providers: { example: [damaged, null] } })
    await writeFile(storePath, partial)
    for (let i = 0; i < 2; i++) {
      ok((await pool.listApiKeyPools()).example?.some(row => row.id === damaged.id), '坏记录不妨碍读取其他有效项')
    }
    ok(!(await pool.addApiKey('example', 'fixture')).ok && await readFile(storePath, 'utf8') === partial &&
      (await readdir(yanDir)).filter(name => name.startsWith('api-keys.json.corrupt-')).length === 1, '坏表拒绝覆盖且同一内容只备份一次')
    await writeFile(storePath, '{bad json')
    ok(!(await pool.addApiKey('deepseek', 'sk-z')).ok, '列表文件损坏时拒绝写入，保护已存的 key')
  } finally {
    if (prev.pi === undefined) delete process.env.YAN_PI_DIR
    else process.env.YAN_PI_DIR = prev.pi
    if (prev.yan === undefined) delete process.env.YAN_DATA_DIR
    else process.env.YAN_DATA_DIR = prev.yan
  }
}

await runSuite(import.meta.url, async (ok) => {
  await runApiKeyPoolTests(ok)
})

import './lib/test-isolate.mjs'
import { createServer } from 'node:http'
import { runSuite } from './lib/test-suite.mjs'

function serve(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/v1` }))
  })
}

await runSuite(import.meta.url, async (ok, compile) => {
  const { checkProviderKey } = await compile('src/main/api-key-check.ts', { external: ['electron'] })
  const seen = []
  const { server, url } = await serve((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization ?? '', xKey: req.headers['x-api-key'] ?? '' })
    const good = req.headers.authorization === 'Bearer sk-good' || req.headers['x-api-key'] === 'sk-good'
    res.writeHead(good ? 200 : 401, { 'content-type': 'application/json' })
    res.end(JSON.stringify(good ? { data: [{ id: 'm1' }] } : { error: 'invalid api key' }))
  })
  try {
    const endpoint = async () => ({ baseUrl: url, api: 'openai-completions' })
    ok((await checkProviderKey({ key: 'sk-good', endpoint })).state === 'ok', '对的 Key：列模型成功')
    ok(seen.at(-1)?.url === '/v1/models' && seen.at(-1)?.auth === 'Bearer sk-good', '只读 /models，Key 走 Bearer', JSON.stringify(seen.at(-1)))
    ok((await checkProviderKey({ key: 'sk-bad', endpoint })).state === 'rejected', '错的 Key：401 判为被拒')
    ok((await checkProviderKey({ key: 'sk-good', endpoint: async () => ({ baseUrl: url, api: 'anthropic-messages' }) })).state === 'ok', 'Anthropic 协议用 x-api-key')
    ok((await checkProviderKey({ key: '  ', endpoint })).state === 'unknown', '空 Key 不检查')

    let calls = 0
    const late = async () => (++calls >= 3 ? { baseUrl: url } : null)
    ok((await checkProviderKey({ key: 'sk-good', endpoint: late, waitMs: 5000 })).state === 'ok' && calls === 3, '等 pi 重启后列出这家再检查', String(calls))
    ok((await checkProviderKey({ key: 'sk-good', endpoint: async () => null, waitMs: 0 })).state === 'unknown', '拿不到地址时不下结论')
    ok((await checkProviderKey({ key: 'sk-good', endpoint: async () => ({ baseUrl: 'http://127.0.0.1:1/v1' }) })).state === 'unknown', '连不上时不下结论')
  } finally {
    server.close()
  }

  const { errorCardModel } = await compile('src/renderer/src/features/session/turn-lines.ts')
  const auth = errorCardModel('401 Incorrect API key provided')
  ok(auth?.kind === 'auth' && auth.actions[0] === 'settings' && auth.actions.includes('model'), '认证失败卡先给「去设置」，再给「换模型」', JSON.stringify(auth?.actions))
  ok(!errorCardModel('429 Too Many Requests')?.actions.includes('settings'), '限流卡不出现「去设置」')
})

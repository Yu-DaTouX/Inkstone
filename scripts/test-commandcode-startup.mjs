import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

await runSuite(import.meta.url, async (ok) => {
  const source = await readFile('integrations/commandcode-proxy/proxy.mjs', 'utf8')
  const logs = []
  runInNewContext(source.slice(source.lastIndexOf('server.listen(')), {
    server: { listen: (_port, _host, start) => start() }, CFG: { apiKey: 'unused-fixture' }, MODELS: [],
    CLIENT_DRAIN_TIMEOUT_MS: 0, KEEPALIVE_TIMEOUT_MS: 1, STREAM_IDLE_TIMEOUT_MS: 1, NONSTREAM_IDLE_TIMEOUT_MS: 1,
    MAX_INFLIGHT: 1, UPSTREAM_PROXY: '', redactProxyUrl: () => '', UPSTREAM_RETRY_MAX: 2, UPSTREAM_RETRY_BASE_MS: 1,
    MAX_BODY_SIZE: 100 * 1048576, log: (_level, message, data) => logs.push({ message, data })
  })
  const start = logs.find(item => item.message === 'CC Proxy started').data
  ok(/client/i.test(start.session) && /content/i.test(start.session), '会话标识说明客户端优先及内容派生回退')
  ok(start.upstreamRetry.includes('/v1/chat/completions'), '仅聊天补全路径声明重试')
  ok(logs.some(({ message }) => /Authorization/.test(message) && /x-api-key/.test(message)), '请求级鉴权不受旧配置字段影响')
  ok(logs.some(({ data }) => data?.hint && !data.hint.includes('README')), '高内存警告不引用已移除的部署说明')
})

import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const providers = await compile('src/renderer/src/t3/adapters/providers.ts')
  const info = (id, kind, status, authKey = id, name = id) => ({ id, name, kind, status, authKey, envVar: '', ...(kind === 'subscription' ? { inAppLogin: true } : {}) })
  const entries = providers.providerInstanceEntries({
    models: [{ id: '~anthropic/claude-opus-latest', name: 'Anthropic: Claude Opus Latest', provider: 'openrouter', reasoning: true, contextWindow: 1 }],
    providers: [
      info('openrouter', 'subscription', 'missing', 'openrouter', 'OpenRouter'),
      info('openrouter-key', 'api_key', 'ready', 'openrouter', 'OpenRouter（API key）'),
      info('xai', 'subscription', 'missing', 'xai', 'xAI'),
      info('xai-api', 'api_key', 'ready', 'xai', 'xAI（API key）'),
      info('openai-codex', 'subscription', 'ready', '')
    ],
    order: [],
    setupMessage: () => ''
  })
  const ids = entries.map((entry) => entry.instanceId)
  ok(!ids.includes('openrouter-key') && !ids.includes('xai-api'), '凭据项按 authKey 归并，不再多出空的「（API key）」供应商', ids.join(','))
  ok(ids.filter((id) => id === 'openrouter').length === 1, 'OpenRouter 只出现一次')
  const xai = entries.find((entry) => entry.instanceId === 'xai')
  ok(xai?.isAvailable === true && xai.displayName === 'xAI', '只配了 key 时归并后的供应商仍可用，名称取订阅项', JSON.stringify(xai))
  ok(ids.includes('openai-codex'), '没有 authKey 的订阅按自身 id 保留')

  const groups = await compile('src/renderer/src/t3/components/chat/modelPickerGroups.ts')
  const vendor = groups.modelVendor('~anthropic/claude-opus-latest')
  ok(vendor?.key === 'anthropic' && vendor.label === 'Anthropic', 'OpenRouter 的 ~ 别名归到正确厂商', JSON.stringify(vendor))
  ok(groups.modelVendor('~deepseek/deepseek-flash-latest')?.key === 'deepseek', '~deepseek 归到 DeepSeek')
})

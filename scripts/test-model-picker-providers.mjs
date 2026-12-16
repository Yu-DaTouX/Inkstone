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

  const order = await compile('src/renderer/src/t3/components/chat/providerSidebarOrder.ts')
  const icons = Array.from({ length: 5 }, (_, i) => ({ top: i * 44, height: 40 }))
  ok(order.providerDropIndex(icons, 1, 0) === 1, '没拖动时原位')
  ok(order.providerDropIndex(icons, 1, 40) === 1, '没过下一项中心时不换位')
  ok(order.providerDropIndex(icons, 1, 45) === 2, '过了下一项中心就换到下一位')
  ok(order.providerDropIndex(icons, 1, 3 * 44) === 4, '拖到底（被夹在末项）能放到最后')
  ok(order.providerDropIndex(icons, 3, -3 * 44) === 0, '拖到顶能放到最前')
  ok(order.providerDropIndex(icons, 4, -45) === 3, '往上过了上一项中心就换位')

  ok(order.moveProviderAt(['a', 'b', 'c', 'd'], 0, 2).join() === 'b,c,a,d', '往后挪')
  ok(order.moveProviderAt(['a', 'b', 'c', 'd'], 3, 1).join() === 'a,d,b,c', '往前挪')
  ok(order.moveProviderAt(['a', 'b'], 0, 5).join() === 'a,b', '越界不动')

  const merged = order.mergeVisibleProviderOrder(['openai', 'off', 'deepseek', 'anthropic'], ['anthropic', 'openai', 'deepseek'])
  ok(merged.join() === 'anthropic,off,openai,deepseek', '侧栏没列出的（已停用）供应商留在原位', merged.join())

  const sortable = ['openai', 'deepseek', 'anthropic', 'antigravity', 'newcomer'].map((instanceId) => ({ instanceId }))
  const sorted = order.sortByProviderOrder(sortable, ['antigravity', 'anthropic', 'openai', 'deepseek']).map((e) => e.instanceId)
  ok(sorted.join() === 'antigravity,anthropic,openai,deepseek,newcomer', '按保存的顺序排，Antigravity 也能挪，新增供应商排在末尾', sorted.join())
  ok(order.sortByProviderOrder(sortable, []).map((e) => e.instanceId).join() === sortable.map((e) => e.instanceId).join(), '没保存过顺序时保持原样')
})

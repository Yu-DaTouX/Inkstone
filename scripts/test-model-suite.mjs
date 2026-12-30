import { runSuite } from './lib/test-suite.mjs'

import { readFile } from 'node:fs/promises'

await runSuite(import.meta.url, async (ok, compile, { compileInline }) => {
  {
    const clock = await readFile('src/renderer/src/patterns/model-bot/clock.ts', 'utf8')
    const { change } = await compileInline(`
      import { followTool, IDLE_TOOL } from './src/renderer/src/patterns/model-bot/draw'
      const reduced = true
      ${clock.slice(clock.indexOf('function toolOf('), clock.indexOf('function moving('))}
      export function change(tool, incoming) {
        const entry = { mood: 'work', dirty: false, tool: tool ?? IDLE_TOOL, incoming }
        trackTool(entry, 1)
        return entry
      }
    `)
    const command = { look: 'command', id: 'a' }
    const first = change(null, command)
    ok(first.dirty, '减少动效时进入工具状态也要静态重绘')
    ok(!change(first.tool, command).dirty, '工具未变不重复重绘')
    const second = change(first.tool, { look: 'read', id: 'b' })
    ok(second.dirty && second.tool.id === 'b', '同一状态切换工具重绘')
    const idle = change(second.tool, null)
    ok(idle.dirty && !idle.tool.look, '无持续时钟时工具结束立即恢复静态姿态')
  }
  // test-model-bot-pace
  {
    const { paintDue } = await compile('src/renderer/src/patterns/model-bot/clock.ts')
    const run = (steps) => {
        const entry = { dirty: false, moved: false }
        return steps.map(([active, paced]) => paintDue(entry, active, paced))
      }
    const settled = run([[true, true], [true, false], [false, false], [false, false]])
    ok(settled[0] && !settled[1], '在动时只在节拍上画')
    ok(settled[2], '从在动变静止的那一帧即使不在节拍上也补画一次静止姿态')
    ok(!settled[3], '静止后不再重画')
    const onBeat = run([[true, true], [false, true], [false, true]])
    ok(onBeat[1] && !onBeat[2], '停下的那一帧恰在节拍上时只画一次')
    const idle = run([[false, true], [false, false]])
    ok(!idle[0] && !idle[1], '一直静止且没有标脏时不画')
    const entry = { dirty: true, moved: false }
    ok(paintDue(entry, false, false) && !entry.dirty, '标脏时立即画并清除标记')
    ok(paintDue({ dirty: true, moved: false }, true, false), '在动但不在节拍上时，标脏仍立即画')
    const marked = { dirty: true, moved: false }
    paintDue(marked, true, false)
    ok(paintDue(marked, false, false), '标脏画的是运动中的姿态时，停下后仍补画静止姿态')
  }
  // test-model-picker-providers
  {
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
    const slots = [1, 2].map(i => 'openai-codex-' + i + '-' + String(i).repeat(24))
    const picker = models => providers.providerInstanceEntries({ models: models.map(provider => ({ provider, id: 'm' })),
      providers: [info('openai-codex', 'subscription', 'ready', '', 'ChatGPT')], order: ['openai-codex'], setupMessage: () => '' })
    const dual = picker(slots)
    ok(dual.length === 2 && dual.every((e, i) => e.instanceId === slots[i] && e.displayName === 'ChatGPT' && providers.shouldShowInstanceBadge(e.driverKind)), '两个 ChatGPT 账号分别展示，不额外保留空的原生供应商')
    ok(!providers.shouldShowInstanceBadge(picker(['openai-codex'])[0].driverKind) && !providers.shouldShowInstanceBadge(picker(slots.slice(1))[0].driverKind), '单账号及删除后只剩一号时不加角标')
    const groups = await compile('src/shared/model-picker-groups.ts')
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
  }
})

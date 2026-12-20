import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

const { assistantRows, modelLabel, modelKey, sortByProviderThenNewest, buildGroupedEntries, rankModelPickerSearch } = await importTestBundle({
  stdin: {
    contents: `
      export * from './src/web-remote/src/components/message-turns'
      export * from './src/shared/model-selection'
      export * from './src/shared/model-picker-groups'
      export * from './src/shared/model-picker-search'
    `,
    resolveDir: process.cwd(), loader: 'ts'
  }
})

const step = { role: 'assistant', id: 's', toolCalls: [{ id: 'c1', imageIndexes: [1] }], model: 'p/gpt-6' }
const next = { role: 'assistant', id: 't', toolCalls: [{ id: 'c2' }], text: '进度' }
const answer = { role: 'assistant', id: 'r', text: '完成' }
const receipts = assistantRows([step, next, answer])
assert.deepEqual([...receipts.keys()], ['r'], '同一轮只展示一份回执')
assert.deepEqual(receipts.get('r').toolCalls.map(c => c.id), ['c1', 'c2'])
assert.equal(receipts.get('r').model, step.model)
assert.equal(answer.toolCalls, undefined, '不向原始消息回填工具或图片')
assert.deepEqual([...assistantRows([step, { role: 'user', id: 'u' }, answer]).keys()], ['s', 'r'])
assert.deepEqual([...assistantRows([{ ...step, error: '失败' }, answer]).keys()], ['s', 'r'])
assert.deepEqual([...assistantRows([answer, { ...answer, id: 'r2' }]).keys()], ['r', 'r2'])

const models = sortByProviderThenNewest([
  { provider: 'other', id: 'gpt-6', name: '另一个模型' },
  ...[4, 5, 6, 7].map(n => ({ provider: 'p', id: `gpt-${n}`, name: `GPT ${n}` }))
], ['p'])
assert.deepEqual(models.map(m => m.id), ['gpt-7', 'gpt-6', 'gpt-5', 'gpt-4', 'gpt-6'])
assert.equal(modelLabel(step, models), 'GPT 6')
assert.equal(modelLabel({ provider: 'other', model: 'gpt-6' }, models), '另一个模型')
assert.notEqual(modelKey(models[1]), modelKey(models.at(-1)))
const grouped = expanded => buildGroupedEntries({
  models: models.slice(0, 4).map(m => ({ ...m, slug: m.id, instanceDisplayName: m.provider })),
  isFavorite: m => m.id === 'gpt-4', isActive: m => m.id === 'gpt-6',
  legacyExpanded: expanded, favoritesLabel: '收藏', othersLabel: '其他'
})
assert.deepEqual(grouped(false).map(e => e.model?.slug ?? e.kind), ['gpt-4', 'gpt-7', 'gpt-6', 'legacy'])
assert.equal(grouped(true).at(-1).model.slug, 'gpt-5')
const results = rankModelPickerSearch(models, 'other gpt-6', m => ({
  name: m.name, shortName: m.id, providerDisplayName: m.provider, driverKind: m.provider
}))
assert.deepEqual(results, [models.at(-1)], '跨服务商的多词查询保留完整身份')

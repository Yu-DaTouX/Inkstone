import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const src = await readFile('src/renderer/src/t3/components/chat/ModelPickerContent.tsx', 'utf8')
  const start = Math.min(src.indexOf('  const jumpModelKeys ='), src.indexOf('  const listEntries:'))
  const { keys } = await compileInline(`
    export function keys(isSearching, legacyExpanded) {
      const selectedInstanceId = 'provider', LEGACY_ROW_KEY = 'legacy', MODEL_JUMP_LIMIT = 9
      const modelPickerModelKey = (id, slug) => slug, getModelDisabledReason = (id, slug) => slug === 'blocked'
      const filteredModels = ['old', 'blocked', 'normal', 'favorite'].map(slug => ({ slug }))
      const groupedEntriesFor = models => [
        {kind:'header'}, ...[3, 1, 2].map(i => ({kind:'model', model:models[i]})),
        {kind:'legacy'}, ...(legacyExpanded ? [{kind:'model', model:models[0]}] : [])
      ]
      ${src.slice(start, src.indexOf('  const listUnits =', start))}
      return jumpModelKeys
    }
  `)
  assert.deepEqual(keys(false, false), ['favorite', 'normal'])
  assert.deepEqual(keys(false, true), ['favorite', 'normal', 'old'])
  assert.deepEqual(keys(true, false), ['old', 'normal', 'favorite'])
  ok(true, '快捷键按可见分组顺序跳过折叠和禁用模型，搜索时沿用结果顺序')
})

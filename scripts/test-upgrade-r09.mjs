import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join, relative, resolve } from 'node:path'
import { importTestOutput } from './lib/test-bundle.mjs'

const root = process.env.YAN_DATA_DIR
const base = 'a049e3951680ae4b7040b93d7307d987d62a67c3'
let n = 0
function load(path, old = false) {
  return importTestOutput({
    entryPoints: [resolve('src/main/' + path + '.ts')], outfile: join(root, 'mod-' + n++ + '.mjs'),
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url)" },
    plugins: old ? [{ name: 'legacy', setup(build) {
      build.onLoad({ filter: /\.ts$/ }, ({ path }) => {
        const file = relative(process.cwd(), path).replaceAll('\\', '/')
        if (file.startsWith('src/')) return { loader: 'ts', contents: execFileSync('git', ['show', base + ':' + file], {
          windowsHide: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }
        }) }
      })
    } }] : []
  })
}

const legacy = await load('task-plan-store', true)
const upgraded = await load('task-plan-store')
const sessionId = 'task-roundtrip'
const apply = async (store, request) => {
  const result = await store.applyTaskPlanOperation({ sessionId, round: 1, request })
  assert.ok(result.ok, result.message)
}
await apply(legacy, { action: 'set', operationId: 'one', items: [{ text: '起草' }] })
await apply(upgraded, { action: 'add', operationId: 'two', scope: '仅整理文档', items: [{ text: '检查' }] })
assert.equal((await upgraded.currentTaskPlan(sessionId)).state.scope, '仅整理文档')
assert.equal((await legacy.currentTaskPlan(sessionId)).state.todos.length, 2)
await apply(legacy, { action: 'complete', operationId: 'three', index: 1 })
const { state } = await upgraded.currentTaskPlan(sessionId)
assert.equal(state.todos.length, 2)
const items = [{ text: '起草' }, { text: '检查' }]
await apply(upgraded, { action: 'set', operationId: 'replace', items })
assert.equal((await upgraded.currentTaskPlan(sessionId)).state.scope, undefined)
await apply(upgraded, { action: 'set', operationId: 'scoped', scope: '旧范围', items })
await apply(legacy, { action: 'clear', operationId: 'reset' })
await apply(legacy, { action: 'set', operationId: 'fresh', items })
assert.equal((await upgraded.currentTaskPlan(sessionId)).state.scope, undefined)
assert.equal(state.scope, '仅整理文档', '旧版仅勾选完成不应清掉整份计划的范围')

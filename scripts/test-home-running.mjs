import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

const { hasOtherRunningSession } = await importTestBundle({ entryPoints: ['src/renderer/src/features/session/home-running.ts'] })
const runner = { runId: 'other', cwd: 'E:\\Code\\App\\', running: true }
const matches = (patch) => hasOtherRunningSession('e:/code/app', [{ ...runner, ...patch }], 'current')
assert.equal(matches({}), true)
for (const patch of [{ running: false }, { failed: true }, { runId: 'current' }, { cwd: 'E:/code/app-worktrees/a' }, { cwd: 'E:/code/app/src' }]) {
  assert.equal(matches(patch), false)
}
assert.equal(hasOtherRunningSession('', [runner]), false)
console.log('✓ 同目录匹配、当前会话排除、结束与失败、工作树与子目录隔离')

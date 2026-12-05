import './lib/test-isolate.mjs'
import { importTestFile as compile } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'

async function run() {
  await withTestDir('inkstone-subagent-panes-', async (dir) => {
    const panes = await compile('src/renderer/src/features/workbench/subagent-panes.ts', join(dir, 'subagent-panes.mjs'))

    assert.equal(panes.subagentPaneId('sub-1a'), 'subagent:sub-1a')
    assert.equal(panes.subagentRunOfPane('subagent:sub-1a'), 'sub-1a')
    assert.equal(panes.subagentRunOfPane('subagent:'), null)
    assert.equal(panes.subagentRunOfPane('subagent:../x'), null)
    assert.equal(panes.subagentRunOfPane('subagent:a b'), null)
    assert.equal(panes.subagentRunOfPane(`subagent:${'a'.repeat(97)}`), null)
    assert.equal(panes.subagentRunOfPane('files'), null)
    assert.equal(panes.subagentRunOfPane(null), null)

    assert.deepEqual(panes.removedRunIds([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [{ id: 'b' }]), ['a', 'c'])
    assert.deepEqual(panes.removedRunIds([{ id: 'a' }], [{ id: 'a' }, { id: 'n' }]), [])

    console.log('subagent-panes: 通过')
  })
}

await run()

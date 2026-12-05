import './lib/test-isolate.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'

await withTestDir('yan-subagent-id-', async (dir) => {
  const outfile = join(dir, 'id.mjs')
  const { normalizeSubagentId } = await importTestOutput({ entryPoints: ['src/shared/subagent-id.ts'], outfile, logLevel: 'silent' })

  assert.equal(normalizeSubagentId('sub-a1b2c3d4'), 'sub-a1b2c3d4')
  assert.equal(normalizeSubagentId('  sub-a1  '), 'sub-a1', '两侧空白去掉')
  assert.equal(normalizeSubagentId('sub-ABC-1'), 'sub-ABC-1', '历史 id 的字母与连字符仍可读')
  assert.equal(normalizeSubagentId('sub/../etc'), null, '不含路径分隔符')
  assert.equal(normalizeSubagentId('sub-..'), null, '不含点号')
  assert.equal(normalizeSubagentId('other-a1'), null, '必须是 sub- 前缀')
  assert.equal(normalizeSubagentId('sub-'), null, '子代理 id 不能只有前缀')
  assert.equal(normalizeSubagentId(''), null)
  assert.equal(normalizeSubagentId(undefined), null)
  assert.equal(normalizeSubagentId(42), null)

  console.log('test-subagent-id: 通过')
})

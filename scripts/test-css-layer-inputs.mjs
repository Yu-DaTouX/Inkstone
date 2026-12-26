import { runSuite } from './lib/test-suite.mjs'
import { spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { tempDir }) => {
  const dir = await tempDir('inkstone-layer-')
  const empty = join(dir, 'empty')
  await mkdir(empty)
  await writeFile(join(dir, 'app.css'), '.x { color: red }')
  const run = (...args) => spawnSync(process.execPath, ['scripts/css-layer-check.mjs', ...args], { encoding: 'utf8' })
  assert.equal(run(dir).status, 2, '缺少迁移后目录应报告用法错误')
  for (const args of [[dir, join(dir, 'missing')], [empty, empty], [dir, empty], [empty, dir]]) {
    const result = run(...args)
    assert.equal(result.status, 2, result.stderr)
    assert.doesNotMatch(result.stdout, /层叠等价/)
  }
  ok(run(dir, dir).status === 0, '有实际规则的同目录比较通过')
  await writeFile(join(empty, 'app.css'), '.x { color: blue }')
  ok(run(dir, empty).status === 1, '真实差异仍报告不等价')
})

import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok) => {
  const read = path => readFile(path, 'utf8')
  const scripts = JSON.parse(await read('package.json')).scripts
  const launch = await read('scripts/launch.mjs')
  const lint = await read('scripts/lint-css.mjs')
  const hints = [!lint.includes('DESIGN.md'), Boolean(scripts['dev:watch']?.includes('--watch') && launch.includes('npm run dev:watch'))]
  assert.deepEqual(hints, [true, true], '样式守卫不引用已删除文档，开发提示使用可运行的监听脚本')
  ok(lint.includes('minmax(0, 1fr)'), '保留网格修复建议')
})

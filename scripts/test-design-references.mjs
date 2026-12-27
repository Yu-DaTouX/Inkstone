import { runSuite } from './lib/test-suite.mjs'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok) => {
  const read = path => readFile(path, 'utf8')
  const main = await read('.storybook/main.ts')
  assert.equal(main.match(/^  core:/gm)?.length, 1, 'Storybook core 配置不能重复定义')
  assert.match(main, /core:\s*\{\s*disableTelemetry:\s*true/)
  const preview = await read('.storybook/preview.ts')
  const base = await read('src/renderer/src/design/base.css')
  const tokens = await read('src/renderer/src/design/tokens.generated.css')
  const root = { style: {}, dataset: {} }
  runInNewContext(preview.slice(preview.indexOf('    const root ='), preview.lastIndexOf('}', preview.indexOf('  return Story()'))), {
    document: { documentElement: root }, density: 'standard', theme: 'light'
  })
  for (const [key, property] of [['fontSize', 'font-size'], ['lineHeight', 'line-height']]) {
    const token = root.style[key].match(/^var\((--[^)]+)\)$/)?.[1]
    assert.ok(token && tokens.includes(token + ':'), 'Storybook 根元素引用有效令牌：' + token)
    ok(base.includes(`${property}: ${root.style[key]}`), `${property} 与应用基础排版一致`)
  }
})

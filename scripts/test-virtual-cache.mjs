import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

await withTestDir('inkstone-virtual-cache-', async (dir) => {
  let passed = 0
  const check = (name, fn) => { fn(); passed++; console.log(`  ✓ ${name}`) }
  const outfile = join(dir, 'cache.mjs')
  await build({ entryPoints: [resolve('src/renderer/src/features/session/virtual-cache.ts')], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'error' })
  const { CONTENT_WEIGHT_LIMIT, readVirtualCache, saveVirtualCache, sessionWeight, turnWeight, virtualizeSession } = await import(pathToFileURL(outfile).href)
  const ids = ['a', 'b', 'c']
  const cache = [[100, 240, 300], 240]
  const read = (identity, ids, width) => readVirtualCache(identity, () => ({ ids, width }))
  check('没有缓存时不读取布局', () => {
    assert.equal(readVirtualCache('not-cached', () => assert.fail('首次打开无需测量缓存输入')), undefined)
  })
  check('相同会话、行序列和宽度复用测量', () => {
    saveVirtualCache('session', ids, 800, cache)
    assert.equal(read('session', [...ids], 800), cache)
  })
  check('宽度变化或行身份变化时不复用旧尺寸', () => {
    assert.equal(read('session', ids, 600), undefined)
    assert.equal(read('session', ['a', 'b'], 800), undefined)
    assert.equal(read('session', ['a', 'x', 'c'], 800), undefined)
    assert.equal(read('other', ids, 800), undefined)
  })
  check('拒绝空列表和长度不一致的快照', () => {
    saveVirtualCache('empty', [], 800, [[], 240])
    saveVirtualCache('wrong', ids, 800, [[100], 240])
    assert.equal(read('empty', [], 800), undefined)
    assert.equal(read('wrong', ids, 800), undefined)
  })
  check('测量快照数量有界', () => {
    for (let i = 0; i < 17; i++) saveVirtualCache(`bounded-${i}`, ids, 800, cache)
    assert.equal(read('bounded-0', ids, 800), undefined)
    assert.equal(read('bounded-16', ids, 800), cache)
  })
  check('虚拟列表进入阈值不变，退出留出滞回区间', () => {
    assert.equal(virtualizeSession(false, 80, 200), false)
    assert.equal(virtualizeSession(false, 81, 100), true)
    assert.equal(virtualizeSession(false, 70, 201), true)
    assert.equal(virtualizeSession(true, 80, 200), true)
    assert.equal(virtualizeSession(true, 65, 160), true)
    assert.equal(virtualizeSession(true, 64, 160), false)
  })
  const user = (id, text) => ({ kind: 'user', id, msg: { id, role: 'user', text } })
  const reply = (id, text, extra = {}) => ({ kind: 'assistant', id, response: { id, text, hasTools: false }, commentary: [], tools: [], streaming: false, ...extra })
  check('条数少但正文很长时按内容量进入窗口化', () => {
    const light = Array.from({ length: 80 }, (_, i) => i % 2 ? reply(`a${i}`, 'x'.repeat(400)) : user(`u${i}`, 'q'.repeat(400)))
    const heavy = Array.from({ length: 80 }, (_, i) => i % 2 ? reply(`a${i}`, 'x'.repeat(35_000)) : user(`u${i}`, 'q'))
    assert.equal(virtualizeSession(false, 80, 80, sessionWeight(light)), false)
    assert.equal(virtualizeSession(false, 80, 80, sessionWeight(heavy)), true)
    assert.equal(virtualizeSession(true, 40, 40, CONTENT_WEIGHT_LIMIT * 0.85), true)
    assert.equal(virtualizeSession(true, 40, 40, CONTENT_WEIGHT_LIMIT * 0.75), false)
  })
  check('代码块、表格和工具行比同长度正文更重', () => {
    const plain = turnWeight(reply('p', 'a'.repeat(200)))
    const code = turnWeight(reply('c', '```ts\n' + 'a'.repeat(190) + '\n```'))
    const table = turnWeight(reply('t', '| a |\n| - |\n| b |\n| c |'))
    const tools = turnWeight(reply('w', '', { tools: [{ id: '1' }, { id: '2' }] }))
    assert.ok(code > plain + 1000)
    assert.ok(table > 20 + 100)
    assert.ok(tools >= 1600)
  })
  check('流式回合只计长度，完成的回合按身份缓存', () => {
    const live = reply('s', '```\n' + 'a'.repeat(100), { streaming: true })
    assert.equal(turnWeight(live), live.response.text.length)
    const done = reply('d', 'a'.repeat(50))
    const first = turnWeight(done)
    done.response.text = 'a'.repeat(5000)
    assert.equal(turnWeight(done), first)
  })
  check('累计超过上限即停止', () => {
    let reads = 0
    const turns = Array.from({ length: 10 }, (_, i) => {
      const turn = reply(`r${i}`, '')
      Object.defineProperty(turn, 'tools', { get: () => { reads++; return [] } })
      turn.response.text = 'a'.repeat(100)
      return turn
    })
    assert.ok(sessionWeight(turns, 250) > 250)
    assert.equal(reads, 3)
  })
  console.log(`virtual-cache: ${passed} 项通过`)
})

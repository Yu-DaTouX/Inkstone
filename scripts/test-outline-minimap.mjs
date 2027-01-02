import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { failedTickIndices, pooledTickIndices } = await compile('src/renderer/src/features/session/outline-minimap.ts', { platform: 'neutral' })
  const entries = Array.from({ length: 5000 }, (_, i) => `m${i}`)
  ok(failedTickIndices(entries).length === 0, '没有失败时不保留背景刻度')
  ok(pooledTickIndices(5000, [], 4999, -1).join() === '4999', '跟随末尾时只挂载当前刻度')
  ok(pooledTickIndices(5000, [], 4999, 2496).join() === '2494,2495,2496,2497,2498,4999', '预览点附近保留五个刻度')
  ok(pooledTickIndices(5000, [], -1, 0).join() === '0,1,2', '预览靠近开头时不越界')
  ok(pooledTickIndices(5000, [], 9999, -1).join() === '4999', '当前下标被钳到末尾')
  const failed = entries.map((entry, i) => (i % 2 ? `${entry}\u0001` : entry))
  const kept = failedTickIndices(failed)
  ok(kept.length <= 480 && kept.length > 400, '大量失败标记按像素区间合并', kept.length)
  ok(kept.every((index) => failed[index].endsWith('\u0001')), '合并后只保留真实的失败位置')
  const some = Array.from({ length: 600 }, (_, i) => (i % 2 ? `m${i}\u0001` : `m${i}`))
  ok(failedTickIndices(some).length === 300, '记录不多时失败标记一个不少')
  const sparse = entries.map((entry, i) => (i === 11 || i === 12 || i === 3000 ? `${entry}\u0001` : entry))
  ok(failedTickIndices(sparse).join() === '11,3000', '相邻失败合并，远处失败各自保留')
  ok(pooledTickIndices(5000, [10, 3000], 10, -1).join() === '10,3000', '当前刻度与失败刻度不重复挂载')
})

import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `export * from './src/shared/token-savings'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const empty = m.computeTokenSavings(undefined, 0)
  ok(!empty.hasSavings && empty.hitRate === null && empty.costSavingsRatio === null, '无缓存数据时 hasSavings 为 false')

  const res = m.computeTokenSavings(
    { i: 200_000, o: 50_000, cr: 800_000, cw: 0, r: 0, sv: 3.0, ci: 0.6, co: 0.75, ccr: 0.24, ccw: 0 },
    2.0
  )
  ok(res.hasSavings, '存在缓存命中时 hasSavings 为 true')
  ok(res.cacheReadTokens === 800_000, '正确统计缓存复用 Token')
  ok(Math.abs(res.hitRate - 0.8) < 1e-9, '缓存命中率计算准确')
  ok(Math.abs(res.listCostUsd - 5.0) < 1e-9, '未缓存原价等于实际花费加省下金额')
  ok(Math.abs(res.costSavingsRatio - 0.6) < 1e-9, '综合节省比例等于 3 / 5 = 60%')
})

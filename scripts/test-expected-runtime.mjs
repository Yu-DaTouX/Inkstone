import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { normalizeExpectedRuntime } = await compile('src/main/runs/expected-runtime.ts')

  {
    ok(normalizeExpectedRuntime(undefined) === null, 'undefined → null（老调用）')
    ok(normalizeExpectedRuntime(null) === null, 'null → null（老调用）')
  }

  {
    const valid = normalizeExpectedRuntime({ runId: 'r1', generation: 2 })
    ok(valid && valid.runId === 'r1' && valid.generation === 2, '合法 runId + generation 通过')
    ok(Object.keys(valid).sort().join(',') === 'generation,runId,sessionId', '返回对象只带三个已知字段')
    const full = normalizeExpectedRuntime({ sessionId: 's1', runId: 'r1', generation: 3 })
    ok(full && full.sessionId === 's1' && full.runId === 'r1' && full.generation === 3, '三个字段同时给出时原样返回')
    const onlyRun = normalizeExpectedRuntime({ runId: 'r1' })
    ok(onlyRun && onlyRun.runId === 'r1' && onlyRun.sessionId === undefined && onlyRun.generation === undefined,
      '只给 runId：其余字段为 undefined（不是 invalid）')
  }

  {
    ok(normalizeExpectedRuntime('r1') === 'invalid', '字符串不是合法结构')
    ok(normalizeExpectedRuntime(0) === 'invalid', '数字不是合法结构')
    ok(normalizeExpectedRuntime([]) === 'invalid', '数组空对象无字段也是 invalid')
    ok(normalizeExpectedRuntime({}) === 'invalid', '空对象不是合法结构')
    ok(normalizeExpectedRuntime({ runId: '' }) === 'invalid', '空 runId 非法')
    ok(normalizeExpectedRuntime({ sessionId: '' }) === 'invalid', '空 sessionId 非法')
    ok(normalizeExpectedRuntime({ generation: 0 }) === 'invalid', '0 代次非法')
    ok(normalizeExpectedRuntime({ generation: -1 }) === 'invalid', '负代次非法')
    ok(normalizeExpectedRuntime({ generation: 1.5 }) === 'invalid', '非整数代次非法')
    ok(normalizeExpectedRuntime({ generation: Number.NaN }) === 'invalid', 'NaN 代次非法')
    ok(normalizeExpectedRuntime({ generation: '2' }) === 'invalid', '字符串代次非法')
    ok(normalizeExpectedRuntime({ runId: 5 }) === 'invalid', '非字符串 runId 非法')
    ok(normalizeExpectedRuntime({ sessionId: null }) === 'invalid', 'null sessionId 非法')
    const withExtra = normalizeExpectedRuntime({ runId: 'r1', unknown: 'x' })
    ok(withExtra && withExtra.runId === 'r1' && !('unknown' in withExtra), '额外字段不进返回对象')
  }
})

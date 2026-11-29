import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { projectCapabilityDiscovery } = await compile('src/main/capabilities/discovery-settings.ts')

  const source = (sourceId, okFlag, pages = 1, candidateCount = 0) => ({ sourceId, ok: okFlag, pages, candidateCount })
  const candidate = (patch = {}) => ({
    candidateId: 'npm:left-pad',
    kind: 'skill',
    title: 'left-pad',
    summary: '补齐字符串',
    requirements: ['node'],
    verification: 'metadata-only',
    installKind: 'skill-files',
    score: 42,
    scoreReasons: ['名称匹配'],
    ...patch
  })

  const codeOf = (fn) => {
    try {
      fn()
      return null
    } catch (error) {
      return error?.code ?? error?.message
    }
  }

  const invalidCases = [
    ['非对象', null],
    ['undefined', undefined],
    ['字符串', 'nope'],
    ['数组', []],
    ['缺 query', { sources: [], candidates: [] }],
    ['query 不是字符串', { query: 1, sources: [], candidates: [] }],
    ['sources 不是数组', { query: 'q', sources: {}, candidates: [] }],
    ['缺 candidates', { query: 'q', sources: [] }]
  ]
  for (const [label, raw] of invalidCases) {
    ok(codeOf(() => projectCapabilityDiscovery(raw)) === 'capability_discovery_invalid', `校验：${label} 抛 capability_discovery_invalid`, String(codeOf(() => projectCapabilityDiscovery(raw))))
  }

  {
    const result = projectCapabilityDiscovery({
      query: 'excel',
      reason: 'no-candidates',
      sources: [source('github-skills', true), source('internal-registry', false), source('npm-registry', true, 2, 5)],
      candidates: []
    })
    ok(result.sources.length === 2, '来源过滤：未知 sourceId 被丢弃', JSON.stringify(result.sources))
    ok(result.sources.map((entry) => entry.sourceId).join(',') === 'github-skills,npm-registry', '来源过滤：已知来源保持原顺序', JSON.stringify(result.sources))
    ok(result.sources[1].pages === 2 && result.sources[1].candidateCount === 5, '来源过滤：pages / candidateCount 原样保留', JSON.stringify(result.sources[1]))
  }

  {
    const result = projectCapabilityDiscovery({
      query: 'excel',
      reason: 'all-sources-down',
      sources: [source('github-skills', false), source('npm-registry', false)],
      candidates: []
    })
    ok(result.reason === 'unavailable', '原因：全部来源失败且无候选 → unavailable', String(result.reason))
  }

  {
    const result = projectCapabilityDiscovery({
      query: 'excel',
      reason: 'partial',
      sources: [source('github-skills', false), source('npm-registry', true)],
      candidates: []
    })
    ok(result.reason === 'no-candidates', '原因：有来源成功但无候选 → no-candidates', String(result.reason))
  }

  {
    const result = projectCapabilityDiscovery({ query: 'excel', reason: 'partial', sources: [], candidates: [] })
    ok(result.reason === 'no-candidates', '原因：没有来源报告且无候选 → no-candidates', String(result.reason))
  }

  {
    const result = projectCapabilityDiscovery({ query: 'excel', reason: null, sources: [source('github-skills', false)], candidates: [] })
    ok(result.reason === null, '原因：原始 reason 为空时不改写', String(result.reason))
  }

  {
    const result = projectCapabilityDiscovery({
      query: 'excel',
      reason: 'all-sources-down',
      sources: [source('github-skills', false)],
      candidates: [candidate()]
    })
    ok(result.reason === null, '原因：有候选时 reason 为 null', String(result.reason))
  }

  {
    const result = projectCapabilityDiscovery({
      query: 'excel',
      reason: null,
      sources: [source('npm-registry', true)],
      candidates: [candidate()]
    })
    ok(result.query === 'excel', '映射：query 原样保留', result.query)
    ok(JSON.stringify(result.candidates[0]) === JSON.stringify({ ...candidate() }), '映射：字段按原顺序输出', JSON.stringify(result.candidates[0]))
    ok(!('publisher' in result.candidates[0]) && !('version' in result.candidates[0]), '映射：publisher / version 缺省时不出现该键', JSON.stringify(result.candidates[0]))
  }

  {
    const result = projectCapabilityDiscovery({
      query: 'excel',
      reason: null,
      sources: [source('npm-registry', true)],
      candidates: [candidate({ publisher: '', version: '' })]
    })
    ok(!('publisher' in result.candidates[0]) && !('version' in result.candidates[0]), '映射：publisher / version 为空串时省略', JSON.stringify(result.candidates[0]))
  }

  {
    const result = projectCapabilityDiscovery({
      query: 'excel',
      reason: null,
      sources: [source('npm-registry', true)],
      candidates: [candidate({ publisher: 'someone', version: '1.2.3' })]
    })
    ok(result.candidates[0].publisher === 'someone' && result.candidates[0].version === '1.2.3', '映射：publisher / version 有值时保留', JSON.stringify(result.candidates[0]))
  }

  {
    const result = projectCapabilityDiscovery({
      query: 'excel',
      reason: null,
      sources: [{ ...source('npm-registry', true), extra: 'drop-me' }],
      candidates: [{ ...candidate(), notice: 'drop-me', github: { repo: 'a/b' } }]
    })
    const keys = Object.keys(result.candidates[0]).sort().join(',')
    ok(keys === 'candidateId,installKind,kind,requirements,score,scoreReasons,summary,title,verification', '映射：候选多余字段不透传', keys)
    ok(Object.keys(result.sources[0]).sort().join(',') === 'candidateCount,ok,pages,sourceId', '映射：来源多余字段不透传', Object.keys(result.sources[0]).join(','))
  }
})

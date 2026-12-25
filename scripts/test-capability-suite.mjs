import { runSuite } from './lib/test-suite.mjs'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, readFile, rm } from 'node:fs/promises'

await runSuite(import.meta.url, async (ok, compile) => {
  // test-capability-discovery-settings
  {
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
  }
  // test-capability-launcher
  {
    const { ensureYanLauncher } = await compile('src/main/yan-cli.ts')
    const dir = mkdtempSync(join(tmpdir(), 'yan-launcher-'))
    try {
        const binDir = join(dir, 'bin')
        const first = ensureYanLauncher({ devResourcesDir: 'resources', execPath: 'C:/fake/electron.exe', binDir })
        ok(!!first && readFileSync(first.launcher, 'utf8').includes('C:/fake/electron.exe'), '首次生成启动器')
        const old = new Date(Date.now() - 60_000)
        utimesSync(join(binDir, 'yan.cmd'), old, old)
        const before = statSync(join(binDir, 'yan.cmd')).mtimeMs
        ensureYanLauncher({ devResourcesDir: 'resources', execPath: 'C:/fake/electron.exe', binDir })
        ok(statSync(join(binDir, 'yan.cmd')).mtimeMs === before, '内容没变时不重写启动器')
        ensureYanLauncher({ devResourcesDir: 'resources', execPath: 'C:/other/electron.exe', binDir })
        ok(readFileSync(join(binDir, 'yan.cmd'), 'utf8').includes('C:/other/electron.exe'), '内容变化时替换启动器')
        ok(!readdirSync(binDir).some((name) => name.endsWith('.tmp')), '替换后不留临时文件')

        const blocked = join(dir, 'blocked')
        writeFileSync(blocked, 'not a dir')
        let threw = false
        try {
          ensureYanLauncher({ devResourcesDir: 'resources', execPath: 'x', binDir: join(blocked, 'bin') })
        } catch {
          threw = true
        }
        ok(threw, '启动器写不进去时抛错交给调用方回收能力服务')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    const { CapabilityServer, CAPABILITY_API_VERSION, CAPABILITY_RESULT_MAX_BYTES } = await compile('src/main/capability-server.ts')
    const opsDir = mkdtempSync(join(tmpdir(), 'yan-ops-write-'))
    const payloads = { small: { a: 1, b: [1, 2] }, big: { big: 'x'.repeat(CAPABILITY_RESULT_MAX_BYTES + 10) } }
    const server = new CapabilityServer({
        opsDir,
        handlers: { async run(_command, params) { return { data: payloads[params.kind], summary: { kind: 'probe' } } } }
      })
    try {
        const { url, token } = await server.start({ sessionId: 's', projectId: 'p' })
        const call = async (kind) => {
          const res = await fetch(url, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', connection: 'close' },
            body: JSON.stringify({ apiVersion: CAPABILITY_API_VERSION, sessionId: 's', projectId: 'p', command: 'capabilities.search', params: { kind } })
          })
          return res.json()
        }
        const small = await call('small')
        const smallText = readFileSync(small.resultFile, 'utf8')
        ok(smallText.includes('\n') && JSON.parse(smallText).b.length === 2, '小结果仍按缩进格式落盘')
        const big = await call('big')
        const bigBody = JSON.parse(readFileSync(big.resultFile, 'utf8'))
        ok(bigBody.truncated === true && bigBody.bytes > CAPABILITY_RESULT_MAX_BYTES, '超限结果按紧凑长度判断并截断')
      } finally {
        server.stop()
        rmSync(opsDir, { recursive: true, force: true })
      }
    const raceDir = mkdtempSync(join(tmpdir(), 'yan-ops-race-'))
    try {
        const racer = new CapabilityServer({ opsDir: raceDir })
        const starting = racer.start({ sessionId: 's', projectId: 'p' })
        let second = ''
        try {
          await racer.start({ sessionId: 's', projectId: 'p' })
        } catch (error) {
          second = error instanceof Error ? error.message : String(error)
        }
        ok(/只服务一个会话/.test(second), '启动进行中的重复 start 也被拒绝', second)
        racer.stop()
        let stopped = ''
        try {
          await starting
        } catch (error) {
          stopped = error instanceof Error ? error.message : String(error)
        }
        ok(/已停止/.test(stopped) && !racer.ready, '启动期间被停止时不再开端口', stopped)
      } finally {
        rmSync(raceDir, { recursive: true, force: true })
      }
  }
  // test-capability-server
  {
    const { CapabilityServer, CAPABILITY_API_VERSION } = await compile('src/main/capability-server.ts')
    const opsDir = await mkdtemp(join(tmpdir(), 'yan-ops-'))
    const server = new CapabilityServer({ opsDir })
    const { url, token } = await server.start({ sessionId: 's-1', projectId: 'p-1' })
    const call = async (body, headers = {}) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
            ...headers
          },
          body: JSON.stringify({ apiVersion: CAPABILITY_API_VERSION, ...body })
        })
        return { status: res.status, body: await res.json() }
      }
    const me = { sessionId: 's-1', projectId: 'p-1' }
    const forgedMemory = await call({ ...me, command: 'memory.use', params: { toolCall: { id: 'not-a-tool' }, input: { action: 'write' } } })
    ok(forgedMemory.status === 403 && forgedMemory.body.error === 'memory_requires_host_tool', '仅 CLI 身份不能调用记忆工具')
    for (const action of ['ready', 'scope', 'execute']) {
        const forgedProject = await call({ ...me, command: 'remote.project', params: { action, toolCall: { id: 'not-a-tool' } } })
        ok(forgedProject.status === 403 && forgedProject.body.error === 'remote_project_requires_host_tool', '普通 CLI 不可伪造远程原生工具调用：' + action)
      }
    const good = await call({ ...me, command: 'operations.status', params: { limit: 5 } })
    ok(good.status === 200 && good.body.ok === true, '能力服务：合法请求返回 ok', JSON.stringify(good.body).slice(0, 140))
    ok(typeof good.body.resultFile === 'string', '能力服务：大结果落文件并回路径', String(good.body.resultFile))
    ok(!('data' in good.body), '能力服务：响应只回摘要，不回完整数据', Object.keys(good.body ?? {}).join(','))
    if (typeof good.body.resultFile === 'string') {
        const text = await readFile(good.body.resultFile, 'utf8')
        ok(text.includes('"ops"'), '能力服务：结果文件是结构化 JSON', text.slice(0, 60))
      }
    const forged = await call({ sessionId: 's-1', projectId: 'p-2', command: 'operations.status' })
    ok(
        forged.status === 403 && forged.body.error === 'identity_mismatch',
        '能力服务：伪造 projectId 被拒',
        JSON.stringify(forged.body)
      )
    const forgedSession = await call({ sessionId: 's-9', projectId: 'p-1', command: 'operations.status' })
    ok(forgedSession.status === 403, '能力服务：伪造 sessionId 同样被拒', JSON.stringify(forgedSession.body))
    const badToken = await call({ ...me, command: 'operations.status' }, { authorization: 'Bearer wrong' })
    ok(badToken.status === 401, '能力服务：错误 token 被拒', JSON.stringify(badToken.body))
    const unknown = await call({ ...me, command: 'evil.exfiltrate' })
    ok(
        unknown.status === 400 && unknown.body.error === 'unknown_command',
        '能力服务：未登记命令被拒',
        JSON.stringify(unknown.body)
      )
    const notImpl = await call({ ...me, command: 'skill.read' })
    ok(
        notImpl.status === 200 && notImpl.body.ok === false && /not_implemented/.test(String(notImpl.body.error)),
        '能力服务：未实现命令走完整管道后如实报错',
        JSON.stringify(notImpl.body)
      )
    const subagentRegistered = await call({ ...me, command: 'subagent.list' })
    ok(
        subagentRegistered.status === 200 && subagentRegistered.body.error !== 'unknown_command',
        '能力服务：子代理命令已登记进宿主入口',
        JSON.stringify(subagentRegistered.body)
      )
    const badVersion = await call({ ...me, command: 'operations.status', apiVersion: 999 })
    ok(badVersion.status === 400, '能力服务：协议版本不一致被拒', JSON.stringify(badVersion.body))
    server.stop()
    const afterStop = await call({ ...me, command: 'operations.status' }).catch(() => null)
    ok(afterStop === null || afterStop.status >= 400, '能力服务：stop 后端点不再服务')
    await rm(opsDir, { recursive: true, force: true })
  }
})

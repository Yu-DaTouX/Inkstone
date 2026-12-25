import { runSuite } from './lib/test-suite.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bundleTest } from './lib/test-bundle.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  // local-model-icon
  {
    const caps = await compile('src/shared/model-capabilities.ts')
    const local = (baseUrl) => caps.normalizeModelInfo({ id: 'm', provider: 'p', baseUrl })?.local === true
    ok(local('http://127.0.0.1:8080/v1'), '回环地址算本地')
    ok(local('http://localhost:11434/v1'), 'localhost 算本地')
    ok(local('http://[::1]:1234/v1'), 'IPv6 回环算本地')
    ok(local('http://192.168.1.20:8000/v1') && local('http://10.0.0.5/v1') && local('http://172.20.0.2/v1'), '局域网地址算本地')
    ok(local('http://my-box.local:8080/v1'), 'mDNS 主机名算本地')
    ok(!local('https://api.openai.com/v1'), '公网服务商不算本地')
    ok(!local('http://172.32.0.1/v1') && !local('http://8.8.8.8/v1'), '私网段以外的 IP 不算本地')
    ok(!local(undefined) && !local('not a url'), '没有或无效地址不算本地')
    const providers = await compile('src/renderer/src/t3/adapters/providers.ts')
    const entries = providers.providerInstanceEntries({
        models: [
          { id: 'q', name: 'q', provider: 'ninfer', local: true, reasoning: true, contextWindow: 1 },
          { id: 'g', name: 'g', provider: 'openai', reasoning: true, contextWindow: 1 }
        ],
        providers: [],
        order: [],
        setupMessage: () => ''
      })
    const byId = new Map(entries.map((entry) => [entry.instanceId, entry]))
    ok(byId.get('ninfer')?.local === true, '有本地模型的服务商条目带 local 标记')
    ok(byId.get('openai')?.local === undefined, '云端服务商条目不带 local 标记')
  }
  // local-server-owner
  {
    const root = process.cwd()
    const workDir = join(root, '.tmp', 'local-server-owner', 'unit')
    await rm(workDir, { recursive: true, force: true })
    await mkdir(workDir, { recursive: true })
    await bundleTest({
      entryPoints: ['src/main/browser/local-server-owner.ts'],
      outdir: join(workDir, 'out'),
      outbase: 'src',
      logLevel: 'silent'
    })
    const mod = await import(pathToFileURL(join(workDir, 'out', 'main', 'browser', 'local-server-owner.js')).href)
    const { ok, deepEqual: eq, count: checks } = createCountingAssertions()
    const rows = [
      { pid: 1, ppid: 0, name: 'System' },
      { pid: 100, ppid: 1, name: 'electron' },
      { pid: 200, ppid: 100, name: 'pi' },
      { pid: 210, ppid: 200, name: 'bash' },
      { pid: 220, ppid: 210, name: 'node' },
      { pid: 300, ppid: 100, name: 'pwsh' },
      { pid: 310, ppid: 300, name: 'npm' },
      { pid: 320, ppid: 310, name: 'node' },
      { pid: 400, ppid: 1, name: 'node' },
      { pid: 500, ppid: 999, name: 'node' },
      { pid: 600, ppid: 600, name: 'loop' }
    ]
    eq([...mod.agentOwnedPids(rows, [200, 300])].sort((a, b) => a - b), [210, 220, 310, 320], '后代：pi 与 agent 终端下面的整棵进程树，不含根自己')
    eq([...mod.agentOwnedPids(rows, [])], [], '没有根时没有归属')
    ok(!mod.agentOwnedPids(rows, [200, 300]).has(400), '同级的用户进程不算 agent 起的')
    ok(!mod.agentOwnedPids(rows, [200, 300]).has(500), '父进程已不在表里的孤儿不算（无法证明归属）')
    ok(!mod.agentOwnedPids(rows, [100]).has(100), '根不会把自己算进去')
    eq([...mod.agentOwnedPids([{ pid: 7, ppid: 8, name: 'a' }, { pid: 8, ppid: 7, name: 'b' }], [7])], [8], '环形父子关系不会死循环')
    let now = 1_000_000
    let reads = 0
    let currentRoots = [200]
    const tracker = new mod.AgentServerTracker({
      roots: () => currentRoots,
      readRows: async () => {
        reads++
        return rows
      },
      now: () => now
    })
    const server = (pid, port) => ({ url: `http://127.0.0.1:${port}`, port, host: '127.0.0.1', pid })
    let marked = await tracker.mark([server(220, 5173), server(400, 3000)])
    eq(marked.map((item) => item.agentStarted === true), [true, false], '标记：agent 进程树里的服务带 agentStarted，别的不带')
    ok(reads === 1, '第一次标记读一次进程表')
    await tracker.mark([server(220, 5173), server(400, 3000)])
    ok(reads === 1, '已有结论的进程在窗口内不重复读进程表')
    now += 31_000
    await tracker.mark([server(220, 5173), server(400, 3000)])
    ok(reads === 2, '否定结论超过 30 秒会重新核对，肯定结论保持')
    ok(tracker.owns(220) && !tracker.owns(400), 'owns 与标记一致')
    currentRoots = [200, 300]
    now += 31_000
    marked = await tracker.mark([server(220, 5173), server(320, 4000)])
    eq(marked.map((item) => item.agentStarted === true), [true, true], '新开的 agent 终端里的服务出现后被标记')
    await tracker.mark([server(320, 4000)])
    ok(!tracker.owns(220), '进程不再监听后结论清掉，避免 pid 复用被误认')
    currentRoots = []
    const idle = new mod.AgentServerTracker({ roots: () => currentRoots, readRows: async () => { reads++; return rows }, now: () => now })
    const before = reads
    marked = await idle.mark([server(220, 5173)])
    ok(reads === before && marked[0].agentStarted === undefined, '没有任何 agent 进程时不读进程表、不标记')
    ok(true, "local-server-owner")
  }
})

import './lib/test-isolate.mjs'
import { resolve } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

await runSuite(import.meta.url, async (ok, compile) => {
  const mod = await compile(undefined, {
    stdin: {
      contents: [
        "export * from './src/main/mcp/connection-manager';"
      ].join(''),
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    external: ['@modelcontextprotocol/*', 'electron']
  })
  const fixture = resolve('scripts/fixtures/mcp-list-changed-server.mjs')
  const waitFor = async (condition, label) => {
    for (let index = 0; index < 100 && !condition(); index++) await delay(50)
    ok(condition(), label)
  }

  const stdioConfig = (id, extra = {}) => ({ id, transport: 'stdio', command: process.execPath, args: [fixture], ...extra })

  {
    const manager = new mod.McpConnectionManager([{ id: 'bad', transport: 'http', url: 'invalid-fixture-url' }])
    try {
      const attempt = manager.listToolsRaw('bad')
      let idle = false
      manager.onceIdle(() => { idle = true })
      const failure = await attempt.then(() => null, (error) => error)
      ok(failure && manager.statusOf('bad').status === 'error', '同步初始化失败仍返回错误状态')
      ok(!manager.isBusy() && idle, '同步初始化失败后不残留连接任务，并唤醒空闲等待者')
    } finally {
      await manager.close()
    }
  }

  {
    const manager = new mod.McpConnectionManager([
      stdioConfig('results', { args: [fixture, '--results'] }),
      stdioConfig('loop', { args: [fixture, '--repeating-cursor'] })
    ])
    try {
      ok((await manager.listToolsRaw('results')).map((tool) => tool.name).join() === 'checked,large', '分页的工具清单逐页读全')
      const large = await manager.callTool('results', 'large', {})
      ok(large.content[0].data.length === 12 * 1024 * 1024 && manager.statusOf('results').status === 'ready', '超过 10 MB 的单条结果完整返回，连接不断')
      ok((await manager.callTool('results', 'checked', { n: 1 })).structuredContent.n === 1, '符合输出约定的结构化结果照常返回')
      const mismatch = await manager.callTool('results', 'checked', { n: 'x' }).then(() => null, (error) => error)
      ok(/output schema/.test(mismatch?.message ?? ''), '结构化结果不符合工具声明的输出约定时报错')
      const loop = await manager.listToolsRaw('loop').then(() => null, (error) => error)
      ok(/游标重复|cursor .* repeats/.test(loop?.message ?? ''), '翻页游标重复时停止读取')
    } finally {
      await manager.close()
    }
  }

  {
    const manager = new mod.McpConnectionManager([stdioConfig('replace')])
    const makeTransport = manager.makeTransport.bind(manager)
    let beginCleanup
    let finishCleanup
    const cleaning = new Promise((resolve) => { beginCleanup = resolve })
    const cleanupGate = new Promise((resolve) => { finishCleanup = resolve })
    let closes = 0
    manager.makeTransport = () => ({
      start: async () => { throw new Error('fixture connect failed') },
      close: async () => {
        if (++closes !== 1) return
        beginCleanup()
        await cleanupGate
      }
    })
    const old = manager.listToolsRaw('replace').then(() => null, (error) => error)
    try {
      await cleaning
      await manager.disconnect('replace')
      manager.makeTransport = makeTransport
      const fresh = await manager.listToolsCached('replace')
      ok(fresh.length === 2 && manager.statusOf('replace').status === 'ready', '旧连接清理期间可以建立新连接')
      finishCleanup()
      ok(await old && manager.statusOf('replace').status === 'ready' && await manager.listToolsCached('replace') === fresh, '失败连接的迟到清理不能覆盖新连接状态和工具缓存')
    } finally {
      finishCleanup()
      await old
      await manager.close()
    }
  }

  {
    const manager = new mod.McpConnectionManager([stdioConfig('fx')])
    try {
      const seen = []
      const off = manager.onToolsListChanged((serverId) => seen.push(serverId))
      const first = await manager.listToolsCached('fx')
      ok(first.map((entry) => entry.name).join() === 'note,grow', '连接管理器：初始工具表是 note,grow')
      ok(manager.toolCountOf('fx') === 2, '连接管理器：连接对象记着当前工具数')
      await manager.callTool('fx', 'grow', {})
      await waitFor(() => seen.length === 1, '连接管理器：收到服务发来的 tools/list_changed 并通知订阅者')
      ok(seen[0] === 'fx', '连接管理器：通知里带服务 id')
      ok(manager.toolCountOf('fx') === null, '连接管理器：收到变化后丢掉旧的工具数')
      const second = await manager.listToolsCached('fx')
      ok(second.length === 3 && second.some((entry) => entry.name === 'late1'), '连接管理器：工具缓存随通知失效，下次读到新工具表')
      off()
      await manager.callTool('fx', 'grow', {})
      await delay(300)
      ok(seen.length === 1, '连接管理器：取消订阅后不再通知')
      ok((await manager.listToolsCached('fx')).length === 4, '连接管理器：没有订阅者时缓存照样失效')

      const survivor = []
      manager.onToolsListChanged(() => { throw new Error('listener boom') })
      manager.onToolsListChanged((serverId) => survivor.push(serverId))
      await manager.callTool('fx', 'grow', {})
      await waitFor(() => survivor.length === 1, '连接管理器：某个订阅者抛错不影响其他订阅者')
    } finally {
      await manager.close()
    }
  }

  {
    const manager = new mod.McpConnectionManager([
      stdioConfig('pagination', { args: [fixture, '--changes-during-pagination'] }),
      stdioConfig('cursor', { args: [fixture, '--invalidated-cursor'] }),
      stdioConfig('storm', { args: [fixture, '--changes-on-every-list'] })
    ])
    try {
      const notifications = []
      manager.onToolsListChanged((id) => notifications.push(id))
      const tools = await manager.listToolsCached('pagination')
      ok(tools.map((tool) => tool.name).join() === 'new-head,new-tail', '分页中收到变更时丢弃旧页，从第一页读取新清单')
      ok((await manager.listToolsCached('pagination')) === tools && manager.toolCountOf('pagination') === 2, '只缓存完整的新版本清单和工具数')
      const retried = await manager.listToolsRaw('cursor')
      ok(retried.map((tool) => tool.name).join() === 'new-head,new-tail', '服务拒绝已失效游标时也会从第一页重读')
      const stable = await manager.listToolsRaw('storm').then(() => true, () => false)
      ok(!stable && notifications.filter((id) => id === 'storm').length === 3 && manager.toolCountOf('storm') === null, '持续变化最多读取三次，不返回也不缓存旧清单')
    } finally {
      await manager.close()
    }
  }

})

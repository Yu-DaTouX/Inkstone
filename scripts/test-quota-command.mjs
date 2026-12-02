import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { runQuotaCommand } = await compile('src/main/agent-commands/quota-command.ts')
  const now = new Date(2026, 11, 2, 19, 0).getTime()
  const hour = 3_600_000
  const report = {
    checkedAt: now,
    cards: [
      {
        key: 'yan:openai-codex:a',
        source: 'yan',
        provider: 'openai-codex',
        name: 'a',
        email: 'a@example.com',
        plan: 'plus',
        active: true,
        status: 'ok',
        windows: [
          { id: 'primary', label: '5 小时', used: 52, total: 100, resetAt: now + 5 * hour },
          { id: 'secondary', label: '本周', used: 8, total: 100, resetAt: now + 7 * 24 * hour }
        ],
        resetCredits: { count: 1, nextId: 'secret-id', nextExpiresAt: now + 23 * 24 * hour },
        checkedAt: now
      },
      { key: 'yan:anthropic:b', source: 'yan', provider: 'anthropic', name: 'b', status: 'error', error: 'HTTP 401', windows: [], checkedAt: now }
    ]
  }
  let providerCalls = 0
  const deps = {
    accounts: async () => report,
    provider: async (id) => {
      providerCalls += 1
      return { provider: id, supported: true, windows: [{ id: 'm', label: '本月', used: 3, total: 10 }], checkedAt: now }
    },
    now: () => now
  }

  const all = await runQuotaCommand(deps, {})
  ok(all.summary.kind === 'quota' && all.summary.count === 2, '默认列出全部账号')
  const codex = all.data.accounts[0]
  ok(codex.windows[0].usedPct === 52 && codex.windows[0].resetIn === '5h', '窗口给出已用百分比与距重置时长', JSON.stringify(codex.windows[0]))
  ok(codex.windows[1].resetIn === '7d', '超过一天的重置按天显示', codex.windows[1].resetIn)
  ok(codex.resetCredits.count === 1 && !JSON.stringify(all).includes('secret-id'), '重置卡只报数量与过期时间，不暴露卡 ID')
  ok(all.summary.lines[0].includes('5 小时 52%') && all.summary.lines[0].includes('[active]'), '摘要一行能看出用量与在用账号', all.summary.lines[0])
  ok(all.summary.lines[1].includes('error HTTP 401'), '查询失败的账号如实报错')

  const filtered = await runQuotaCommand(deps, { provider: 'Codex' })
  ok(filtered.summary.count === 1 && filtered.data.accounts[0].provider === 'openai-codex', '--provider 按供应商过滤且不分大小写')
  ok(providerCalls === 0, '账号里有匹配时不再单独查供应商')

  const other = await runQuotaCommand(deps, { provider: 'opencode-go' })
  ok(providerCalls === 1 && other.data.accounts[0].windows[0].usedPct === 30, '账号里没有时回退到供应商额度查询')
})

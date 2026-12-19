import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const sourcesMod = await compile('src/renderer/src/state/context-sources.ts')
  const view = await compile('src/renderer/src/features/workbench/context-pane-view.ts')

  // The shape of pi's `get_session_stats` `contextSources` (packages/coding-agent/src/core/context-sources.ts).
  const raw = {
    sections: [
      { name: 'preamble', tokens: 100 },
      { name: 'tools', tokens: 40 },
      { name: 'project_context', tokens: 300 },
      { name: 'skills', tokens: 120 },
      { name: 'inkstone_session_skills', tokens: 30 },
      { name: 'mcp_servers', tokens: 50 },
      { name: 'codemode', tokens: 80 },
      { name: 'cwd', tokens: 5 }
    ],
    contextFiles: [{ name: 'C:\\Users\\u\\.pi\\agent\\AGENTS.md', tokens: 60 }, { name: 'E:\\proj\\AGENTS.md', tokens: 220 }],
    skills: [{ name: 'office', tokens: 40 }, { name: 'artifact', tokens: 60 }],
    mcpServers: [
      { name: 'mcp__figma', tokens: 20, section: 'mcp_servers' },
      { name: 'mcp__github', tokens: 15, section: 'mcp_servers' },
      { name: 'mcp__docs', tokens: 25, section: 'codemode' }
    ],
    tools: [
      { name: 'read', tokens: 200, mcp: false, declared: true },
      { name: 'bash', tokens: 300, mcp: false, declared: true },
      { name: 'mcp__figma__list', tokens: 90, mcp: true, declared: true },
      { name: 'mcp__figma__list', tokens: 90, mcp: true, declared: true },
      { name: 'grep', tokens: 70, mcp: false, declared: false },
      { name: 'mcp__docs__search', tokens: 50, mcp: true, declared: false }
    ]
  }

  const sources = sourcesMod.contextSourcesFromStats(raw)
  ok(sources.parts.memory === 300 && sources.parts.skills === 150, '记忆文件段与两个技能段（含砚的会话技能）按段计入')
  ok(sources.parts.mcpInfo === 50 + 25 && sources.parts.prompt === 100 + 40 + (80 - 25) + 5, 'codemode 段中列出的 MCP 服务计入服务说明，其余计入系统提示', JSON.stringify(sources.parts))
  ok(sources.parts.builtin === 500 && sources.parts.mcp === 180, '已声明的工具分内置与 MCP')
  ok(sources.deferred.builtin === 70 && sources.deferred.mcp === 50, '未声明但可达的工具计为延迟')
  ok(sources.mcpTools.filter((item) => item.name === 'mcp__figma__list').length === 1 && sources.mcpTools[0].tokens === 180, '同名工具合并、用量累加')
  ok(sources.mcpTools.at(-1).deferred === true && sources.builtinTools.map((item) => item.name).join() === 'bash,read,grep', '清单已声明的按大小排前，延迟的排后并带标记')
  ok(sources.memoryFiles[0].name === 'E:\\proj\\AGENTS.md' && sources.skills[0].name === 'artifact', '记忆文件与技能按大小排序')
  ok(sources.mcpServers.map((item) => item.name).join() === 'mcp__docs,mcp__figma,mcp__github', 'MCP 服务清单跨段合并')
  ok(sourcesMod.contextSourcesFromStats(raw) === sources, '同一份统计只换算一次')
  ok(sourcesMod.contextSourcesFromStats(undefined) === null && sourcesMod.contextSourcesFromStats(null) === null, '统计里没有明细时返回 null')
  const empty = sourcesMod.contextSourcesFromStats({ sections: 'bad', tools: [{ tokens: 5 }] })
  ok(empty && sourcesMod.sourcesTotal(empty) === 0 && empty.builtinTools.length === 0, '字段异常时按空处理，不抛错')

  ok(sourcesMod.sourceItems(sources, 'builtin').every((item) => !item.deferred) && sourcesMod.sourceItems(sources, 'deferredBuiltin').map((item) => item.name).join() === 'grep', '类别对应条目：已发出与延迟分开')
  ok(sourcesMod.sourceItems(sources, 'mcp').length === 1 && sourcesMod.sourceItems(sources, 'deferredMcp').length === 1 && sourcesMod.sourceItems(sources, 'mcpInfo').length === 3 && sourcesMod.sourceItems(sources, 'user').length === 0, 'MCP 工具、服务与无条目类别')
  const half = sourcesMod.scaledSourceItems(sources, 'memory', 150)
  ok(half.length === 2 && Math.abs(half.reduce((n, item) => n + item.tokens, 0) - 140) <= 2, '条目按类别显示值同比例折算', JSON.stringify(half))
  ok(sourcesMod.scaledSourceItems(sources, 'deferredBuiltin', 1)[0].tokens === 70, '延迟加载条目不折算')
  const recall = sourcesMod.contextSourcesFromStats({
    sections: [{ name: 'preamble', tokens: 100 }, { name: 'inkstone_memory', tokens: 110 }],
    tools: [{ name: 'memory', tokens: 170, mcp: false, declared: true }, { name: 'read', tokens: 200, mcp: false, declared: true }]
  })
  ok(recall.parts.globalMemory === 280 && recall.parts.prompt === 100 && recall.parts.builtin === 200 && recall.globalMemory.map((item) => item.name).join() === 'memory,inkstone_memory', '全局记忆单列：常驻段与已发出的 memory 工具', JSON.stringify(recall.parts))
  ok(sourcesMod.sourceItemLabel('inkstone_memory', 'globalMemory', '常驻内容') === '常驻内容' && sourcesMod.sourceItemLabel('memory', 'globalMemory', '常驻内容') === 'memory', '常驻段显示为本地化名称，工具保留原名')
  const memoryOff = sourcesMod.contextSourcesFromStats({ sections: [{ name: 'preamble', tokens: 100 }], tools: [{ name: 'memory', tokens: 170, mcp: false, declared: false }] })
  ok(memoryOff.parts.globalMemory === 0 && memoryOff.deferred.builtin === 170, '关闭时 memory 工具未发出，不计入全局记忆')
  ok(sourcesMod.sourceItemLabel('E:\\proj\\sub\\AGENTS.md', 'memory') === 'sub/AGENTS.md' && sourcesMod.sourceItemLabel('mcp__figma__get_file', 'deferredMcp') === 'figma › get_file' && sourcesMod.sourceItemLabel('mcp__codegraph', 'mcpInfo') === 'codegraph' && sourcesMod.sourceItemLabel('read', 'builtin') === 'read', '条目显示名：路径取末两段，MCP 去前缀并分隔')

  const total = sourcesMod.sourcesTotal(sources)
  const split = sourcesMod.splitSystem(5000, sources, false)
  ok(split.reduce((n, p) => n + p.tokens, 0) === 5000, '有测量时各系统部分按比例缩放到测得总量')
  const compacted = sourcesMod.splitSystem(total + 700, sources, true)
  ok(compacted.at(-1).id === 'summary' && compacted.at(-1).tokens === 700, '压缩后多出的部分归为压缩摘要')
  ok(sourcesMod.splitSystem(5000, null, false) === null, '没有明细时不拆分')

  const slices = [{ id: 'system', tokens: 4000 }, { id: 'user', tokens: 100 }, { id: 'assistant', tokens: 0 }]
  const parts = view.contextParts(slices, sources, false, true)
  ok(parts.filter((p) => p.id !== 'user' && p.id !== 'assistant').reduce((n, p) => n + p.tokens, 0) === 4000 && parts.every((p) => p.id === 'user' || p.id === 'assistant' || p.approx), '只有估算时系统部分标记为约数')
  ok(view.contextParts(slices, null, false, true)[0].id === 'system', '数据未到时保持原五类')

  const usage = { known: true, tokens: 50_000, windowSize: 200_000, compactAt: 180_000 }
  const reserve = view.contextReserve(usage)
  ok(reserve.buffer === 20_000 && reserve.free === 130_000, '自动压缩预留与剩余空间')
  const off = view.contextReserve({ ...usage, compactAt: null })
  ok(off.buffer === null && off.free === 150_000, '自动压缩关闭时没有预留，剩余为窗口减已用')
})

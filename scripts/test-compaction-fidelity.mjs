import './lib/test-isolate.mjs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'
import {
  FIDELITY_MARKER,
  auditCompactionGaps,
  computeToolClearWatermark,
  createCompactionFidelityController
} from '../resources/pi-extensions/compaction-fidelity.js'

await runSuite(import.meta.url, async (ok) => {
  const dir = mkdtempSync(join(tmpdir(), 'inkstone-compact-fidelity-'))
  try {
    let tick = Date.parse('2026-12-26T00:00:00Z')
    const ctrl = createCompactionFidelityController({
      baseDir: dir,
      now: () => {
        tick += 1000
        return new Date(tick)
      }
    })

    const bigOut = (label) => `${label}: ` + 'X'.repeat(1200)
    const toSummarize = [
      { role: 'user', content: '必须保留 `feat/alma-learnings` 分支，不要修改 `danger-guard.js`。参考 v0.20.7 与 https://example.com/spec。' },
      { role: 'assistant', content: '收到，已经检查 `src/main/tunnel.ts` 提交 `7404923d7`。' },
      { role: 'toolResult', toolCallId: 'old-sum-1', content: [{ type: 'text', text: bigOut('SUMMARIZED_TOOL') }] }
    ]
    const toKeep = [
      { role: 'toolResult', toolCallId: 'tc-1', content: [{ type: 'text', text: bigOut('OLD_KEPT_BIG') }] },
      { role: 'toolResult', toolCallId: 'tc-2', content: [{ type: 'text', text: 'short' }] },
      { role: 'toolResult', toolCallId: 'tc-3', content: [{ type: 'text', text: bigOut('RECENT_3') }] },
      { role: 'toolResult', toolCallId: 'tc-4', content: [{ type: 'text', text: bigOut('RECENT_4') }] },
      { role: 'toolResult', toolCallId: 'tc-5', content: [{ type: 'text', text: bigOut('RECENT_5') }] },
      { role: 'toolResult', toolCallId: 'tc-6', content: [{ type: 'text', text: bigOut('RECENT_6') }] }
    ]

    // 1. 水位计算：最近 4 条（或保护窗口内）保持原样，更老的 tc-1 超过阈值成为水位
    const wm = computeToolClearWatermark(toKeep, { keepLast: 4, protectChars: 100, minChars: 600 })
    ok(wm === 'tc-1', `正确算出旧工具输出水位线（实际 ${wm}）`)

    // 2. 自动压缩前归档 + 压缩后缺失项审计（故意让摘要漏掉分支、提交 hash 和用户约束）
    ctrl.onBeforeCompact(
      {
        reason: 'threshold',
        preparation: { messagesToSummarize: toSummarize, messagesToKeep: toKeep }
      },
      { sessionId: 'sess-fid' }
    )
    const state = ctrl.onCompact(
      {
        compactionEntry: {
          id: 'cmp-1',
          summary: 'Summary: checked `src/main/tunnel.ts` for v0.20.7.'
        }
      },
      { sessionId: 'sess-fid' }
    )

    ok(state.archivePaths.length === 1 && readFileSync(state.archivePaths[0], 'utf8').includes('SUMMARIZED_TOOL'), '自动压缩前将完整消息与工具输出落盘为归档')
    ok(state.missingIdentifiers.includes('feat/alma-learnings') && state.missingIdentifiers.includes('7404923d7'), '缺失项审计精准找回摘要漏掉的分支名与提交 hash')
    ok(!state.missingIdentifiers.includes('src/main/tunnel.ts') && !state.missingIdentifiers.includes('v0.20.7'), '摘要已包含的标识符不重复补回')
    ok(state.missingConstraints.some((c) => c.includes('不要修改')), '缺失项审计精准找回摘要漏掉的用户约束')

    // 手动用更紧的保护窗口验证水位清理 + Prompt Cache 前缀稳定性
    const sampleCtxMessages = [
      { role: 'user', content: 'The conversation history before this point was compacted.\n<summary>Summary</summary>' },
      ...toKeep,
      { role: 'user', content: '继续下一步' }
    ]
    // 强制构造带水位状态的 controller（模拟大量工具结果超出 32K 保护窗）
    const ctrl2 = createCompactionFidelityController({ baseDir: dir, now: () => new Date(tick) })
    const bigKeep = Array.from({ length: 8 }, (_, idx) => ({
      role: 'toolResult',
      toolCallId: `b-${idx}`,
      content: [{ type: 'text', text: `OUT_${idx}_` + 'Y'.repeat(10_000) }]
    }))
    ctrl2.onBeforeCompact(
      { reason: 'threshold', preparation: { messagesToSummarize: toSummarize, messagesToKeep: bigKeep } },
      { sessionId: 'sess-cache' }
    )
    const state2 = ctrl2.onCompact({ compactionEntry: { id: 'cmp-2', summary: 'Short summary.' } }, { sessionId: 'sess-cache' })
    ok(state2.clearedThroughToolCallId === 'b-3', `超出 32K 保护窗的旧工具输出设置水位 b-3（实际 ${state2.clearedThroughToolCallId}）`)

    const turn1 = ctrl2.onContext(
      { messages: [sampleCtxMessages[0], ...bigKeep, { role: 'user', content: 'turn 1' }] },
      { sessionId: 'sess-cache' }
    )
    ok(!!turn1?.messages, 'context 钩子返回清理并注入归档指针后的消息')
    ok(turn1.messages[0].content.includes(FIDELITY_MARKER) && turn1.messages[0].content.includes(state2.archivePaths[0]), '压缩摘要末尾确定性注入归档路径与审计补丁')
    ok(turn1.messages[1].content[0].text.includes('Tool output cleared at compaction'), '水位之前的旧大工具输出 b-0 被替换为单行占位')
    ok(turn1.messages[4].content[0].text.includes('Tool output cleared at compaction'), '水位本身 b-3 被替换为单行占位')
    ok(turn1.messages[5].content[0].text.startsWith('OUT_4_'), '水位之后的最近 4 条工具输出原样保留')

    // 模拟下一轮追加了新工具调用：前序消息前缀必须逐字节恒定以保住 Prompt Cache！
    const turn2 = ctrl2.onContext(
      {
        messages: [
          sampleCtxMessages[0],
          ...bigKeep,
          { role: 'user', content: 'turn 1' },
          { role: 'toolResult', toolCallId: 'new-9', content: [{ type: 'text', text: 'NEW_' + 'Z'.repeat(20_000) }] }
        ]
      },
      { sessionId: 'sess-cache' }
    )
    ok(
      JSON.stringify(turn2.messages.slice(0, 1 + bigKeep.length)) === JSON.stringify(turn1.messages.slice(0, 1 + bigKeep.length)),
      '直到下次压缩前，后续回合的前序消息逐字节恒定，不击穿 Prompt Cache'
    )

    // 模拟进程重启后重新读取持久化状态
    const restarted = createCompactionFidelityController({ baseDir: dir })
    const afterRestart = restarted.onContext(
      { messages: [sampleCtxMessages[0], ...bigKeep] },
      { sessionId: 'sess-cache' }
    )
    ok(
      JSON.stringify(afterRestart.messages) === JSON.stringify(turn1.messages.slice(0, 1 + bigKeep.length)),
      '重启进程后从 fidelity-state.json 恢复完全相同的水位与归档指针'
    )

    // 独立检验 auditCompactionGaps 边界
    const emptyAudit = auditCompactionGaps('already has `foo/bar.ts`', { identifiers: [{ token: 'foo/bar.ts', line: '' }], constraints: [] })
    ok(emptyAudit.missingIdentifiers.length === 0, '已包含时不产生多余补丁')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

import './lib/test-isolate.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ToolObservations } = await compile('src/main/tool-observation.ts')
  const { ApprovalBroker } = await compile('src/main/approval-broker.ts')
  const { ApprovalLogStore } = await compile('src/main/approval-log.ts')
  const { appendTurnTiming, readTurnTimings, correlateToolCall, TURN_TIMING_VERSION } = await compile('src/main/turn-timing-store.ts')

  const dir = await mkdtemp(join(tmpdir(), 'inkstone-d7-corr-'))
  try {
    const log = new ApprovalLogStore(() => join(dir, 'approval-log.json'))
    const opened = []
    const broker = new ApprovalBroker({
      canAsk: () => true,
      open: (req) => opened.push(req),
      close: () => {},
      record: (req, ans) => { log.record(req, ans) }
    })

    // 1. 审批放行并真正执行：申请 -> 审批 -> 执行 -> 结果四阶段齐全，且可追回用户请求与 taskId
    const tools = new ToolObservations()
    tools.attempt = 1
    tools.start('call-exec', 'bash', 1000)

    let execApprovalId
    const askPromise = broker.ask({
      runId: 'runner-1',
      sessionId: 'sess-1',
      taskId: 'task-alpha',
      toolCallId: 'call-exec',
      kind: 'danger',
      tool: 'bash',
      title: 'Run build',
      detail: 'npm run build',
      reasons: ['danger'],
      cwd: dir,
      canRemember: false
    }, undefined, (id) => { execApprovalId = id })
    ok(opened.length === 1 && opened[0].taskId === 'task-alpha', 'ApprovalRequest 携带 taskId，与 runnerId (runId) 区分')
    ok(broker.answer(opened[0].id, 'once'), '审批放行')
    const ans = await askPromise
    ok(ans?.choice === 'once' && execApprovalId === opened[0].id, 'onOpened 回调返回 approvalId 且 ApprovalAnswer 保持简洁结构')

    tools.approval('call-exec', 'allow', 120, execApprovalId)
    await tools.host('call-exec', async () => 'done')
    tools.end('call-exec', 'ok', 'modified', 1500)

    // 2. 审批拒绝未执行：executed === false，outcome === 'denied'，仍可追回用户请求与审批记录
    tools.start('call-deny', 'bash', 2000)
    let denyApprovalId
    const denyPromise = broker.ask({
      runId: 'runner-1',
      sessionId: 'sess-1',
      taskId: 'task-alpha',
      toolCallId: 'call-deny',
      kind: 'danger',
      tool: 'bash',
      title: 'Delete file',
      detail: 'rm foo',
      reasons: ['danger'],
      cwd: dir,
      canRemember: false
    }, undefined, (id) => { denyApprovalId = id })
    ok(broker.answer(opened[1].id, 'deny', undefined, '不要删'), '审批拒绝')
    await denyPromise
    tools.approval('call-deny', 'deny', 80, denyApprovalId)
    tools.end('call-deny', 'denied', undefined, 2100)

    // 3. 模型复审记录也保留 taskId
    const reviewUpdate = log.recordReview('sess-1', {
      toolCallId: 'call-review',
      taskId: 'task-beta',
      tool: 'bash',
      title: 'Model review',
      allowed: true,
      reason: 'safe'
    })
    ok(reviewUpdate?.entries.some((e) => e.toolCallId === 'call-review' && e.taskId === 'task-beta'), '模型复审回执保留 taskId')

    // 持久化两段（同一次用户请求 anchorEntryId 下的两个 segment）
    await appendTurnTiming(dir, 'sess-1', {
      v: TURN_TIMING_VERSION,
      logicalTurnId: 'entry-user-1',
      anchorId: 'm1',
      anchorEntryId: 'entry-user-1',
      taskId: 'task-alpha',
      runId: 'run-1-seg1',
      startedAt: 1000,
      endedAt: 2200,
      elapsedMs: 1200,
      terminalReason: 'completed',
      final: true,
      sourceIds: ['m2'],
      modelAttempts: 1,
      observations: tools.snapshot()
    })
    const tools2 = new ToolObservations()
    tools2.attempt = 1
    tools2.start('call-review', 'bash', 3000)
    tools2.end('call-review', 'ok', undefined, 3200)
    await appendTurnTiming(dir, 'sess-1', {
      v: TURN_TIMING_VERSION,
      logicalTurnId: 'entry-user-1',
      anchorId: 'm1',
      anchorEntryId: 'entry-user-1',
      taskId: 'task-beta',
      runId: 'run-2-seg2',
      startedAt: 3000,
      endedAt: 3200,
      elapsedMs: 200,
      terminalReason: 'completed',
      final: true,
      sourceIds: ['m3'],
      modelAttempts: 1,
      observations: tools2.snapshot()
    })

    const records = await readTurnTimings(dir, 'sess-1')
    const receipts = log.list('sess-1')
    ok(records.length === 1 && Array.isArray(records[0].segments) && records[0].segments.length === 2, '多段合并保留每段的 taskId/runId/observations')

    const stale = { ...receipts.find((r) => r.toolCallId === 'call-exec'), id: 'stale', taskId: undefined }
    const missing = correlateToolCall(records, [stale], 'call-exec')
    ok(!missing.approval.receipt, '已知审批 ID 的回执被清理后，不错配同名调用的其他回执')
    const oldReview = { ...stale, toolCallId: 'call-review' }
    const exact = correlateToolCall(records, [oldReview, ...receipts], 'call-review')
    ok(exact.approval.receipt?.taskId === 'task-beta', '复审回执优先匹配当前任务，而不是无任务 ID 的历史记录')

    const execTrace = correlateToolCall(records, receipts, 'call-exec')
    ok(
      execTrace &&
      execTrace.anchorEntryId === 'entry-user-1' &&
      execTrace.taskId === 'task-alpha' &&
      execTrace.segmentRunId === 'run-1-seg1' &&
      execTrace.request.tool === 'bash' &&
      execTrace.request.requestedAt === 1000 &&
      execTrace.approval?.decision === 'allow' &&
      execTrace.approval?.approvalId === opened[0].id &&
      execTrace.approval?.receipt?.taskId === 'task-alpha' &&
      execTrace.execution.executed === true &&
      execTrace.execution.hostCalls === 1 &&
      execTrace.result.outcome === 'ok' &&
      execTrace.result.fileStatus === 'modified',
      '已执行工具调用四阶段完整关联并追回用户请求',
      JSON.stringify(execTrace)
    )

    const denyTrace = correlateToolCall(records, receipts, 'call-deny')
    ok(
      denyTrace &&
      denyTrace.anchorEntryId === 'entry-user-1' &&
      denyTrace.taskId === 'task-alpha' &&
      denyTrace.approval?.decision === 'deny' &&
      denyTrace.approval?.receipt?.feedback === '不要删' &&
      denyTrace.execution.executed === false &&
      denyTrace.result.outcome === 'denied',
      '被拒工具调用明确标出 executed=false 且关联审批拒绝原因',
      JSON.stringify(denyTrace)
    )

    const reviewTrace = correlateToolCall(records, receipts, 'call-review')
    ok(
      reviewTrace &&
      reviewTrace.taskId === 'task-beta' &&
      reviewTrace.segmentRunId === 'run-2-seg2' &&
      reviewTrace.approval?.receipt?.reviewer === 'model' &&
      reviewTrace.execution.executed === true,
      '合并段中的第二段工具调用可追回对应 taskId 与模型复审回执',
      JSON.stringify(reviewTrace)
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

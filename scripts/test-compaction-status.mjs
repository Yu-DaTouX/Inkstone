import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await runCompactionStatusTests(ok, await compile('src/main/compaction.ts'), await compile('src/renderer/src/state/compaction-view.ts', { platform: 'neutral' }))
})

export function runCompactionStatusTests(ok, mod, view) {
  const { reduceCompaction, compactionStatusOf, clearStaleRunning, EMPTY_COMPACTION_STATE, projectTrustedFrom, contextFromRun, contextFromEntry, measuredAfterCompaction } = mod

  const t = (key, vars) => (vars ? `${key}(${Object.values(vars).join(',')})` : key)

  const start = (evt) => reduceCompaction(EMPTY_COMPACTION_STATE, { type: 'compaction_start', ...evt })

  console.log('\n--- N21-2 压缩事件归一化 ---')

  {
    const s = start({ reason: 'manual', startedAt: 1000 })
    ok(s?.running?.status === 'running', 'start：进入 running')
    ok(s?.running?.reason === 'manual', 'start：reason=manual 归一化')
    ok(s?.running?.startedAt === 1000, 'start：采用事件里的 startedAt')
    ok(s?.last === null, 'start：不清上一次的结果（last 仍为 null 只是因为它本来就是空的）')
  }
  {
    const s = reduceCompaction(EMPTY_COMPACTION_STATE, { type: 'compaction_start', reason: 'manual' }, 7777)
    ok(s?.running?.startedAt === 7777, 'start：上游没给 startedAt 时用本地时钟兜底')
  }
  {
    const s = start({ reason: 'task-boundary' })
    ok(s?.running?.reason === undefined, 'start：认不出的 reason 不进 reason')
    ok(s?.running?.reasonRaw === 'task-boundary', 'start：认不出的 reason 保留原文（不显示成“未知”）')
  }
  {
    const s = reduceCompaction(EMPTY_COMPACTION_STATE, { type: 'compaction_start' })
    ok(s?.running !== null && s?.running?.reason === undefined, 'start：完全没有 reason 时仍进入 running')
  }
  {
    const HOUR = 3_600_000
    const idle = (idleMs) => reduceCompaction(start({ reason: 'idle' }), { type: 'compaction_end', reason: 'idle', result: { tokensBefore: 200_000, estimatedTokensAfter: 50_000, details: { idleMs } } })?.last
    const text = (idleMs) => view.compactionReasonText(t, idle(idleMs))
    ok(idle(3 * HOUR)?.reason === 'idle' && idle(3 * HOUR)?.awayMs === 3 * HOUR, '离开后压缩：带回离开多久')
    ok(text(25 * 60_000 + 1) === 'ctx.reasonIdleMinutes(25)', '不到一小时按分钟')
    ok(text(3.6 * HOUR) === 'ctx.reasonIdleHours(3)' && text(47 * HOUR) === 'ctx.reasonIdleHours(47)', '两天内按小时')
    ok(text(75 * HOUR) === 'ctx.reasonIdleDays(3)', '更久按天')
    ok(text(undefined) === 'ctx.reasonIdle' && text(20_000) === 'ctx.reasonIdle', '没有时长或太短时只说缓存过期')
  }
  ok(reduceCompaction(EMPTY_COMPACTION_STATE, { type: 'message_update' }) === null, '非压缩事件返回 null')
  ok(reduceCompaction(EMPTY_COMPACTION_STATE, { type: 'compaction_delta' }) === null, 'compaction_delta 不当作 start/end')

  {
    const running = start({ reason: 'threshold', startedAt: 500 })
    const s = reduceCompaction(running, {
      type: 'compaction_end',
      reason: 'threshold',
      status: 'completed',
      entryId: 'e1',
      endedAt: 900
    })
    ok(s?.running === null, 'end：running 被清掉')
    ok(s?.last?.status === 'completed', 'end：status=completed')
    ok(s?.last?.reason === 'threshold', 'end：reason 保留')
    ok(s?.last?.entryId === 'e1', 'end：带回 pi 写入的摘要条目 id')
    ok(s?.last?.startedAt === 500, 'end：沿用 start 的 startedAt（能算耗时）')
    ok(s?.last?.endedAt === 900, 'end：采用事件里的 endedAt')
  }
  {
    const s = reduceCompaction(EMPTY_COMPACTION_STATE, {
      type: 'compaction_end',
      reason: 'threshold',
      status: 'declined'
    })
    ok(s?.last?.status === 'declined', 'end：status=declined 原样保留（不写成失败）')
    ok(s?.last?.error === undefined, 'end：declined 不是错误，没有 error')
  }
  {
    const s = reduceCompaction(EMPTY_COMPACTION_STATE, {
      type: 'compaction_end',
      reason: 'overflow',
      status: 'failed',
      error: { message: 'boom' },
      endedAt: 42
    })
    ok(s?.last?.status === 'failed', 'end：status=failed')
    ok(s?.last?.error === 'boom', 'end：error 取 message 文本')
    ok(s?.last?.endedAt === 42, 'end：failed 也带 endedAt')
  }

  const manualEnd = (extra) =>
    reduceCompaction(start({ reason: 'manual', startedAt: 1 }), {
      type: 'compaction_end',
      reason: 'manual',
      willRetry: false,
      ...extra
    })

  ok(compactionStatusOf({ result: { summary: 's' }, aborted: false }) === 'completed', '无 status：有 result → completed')
  ok(compactionStatusOf({ result: undefined, aborted: false, errorMessage: 'x' }) === 'failed', '无 status：有 errorMessage → failed')
  ok(compactionStatusOf({ aborted: true }) === 'cancelled', '无 status：aborted=true → cancelled')
  const cancelled = manualEnd({ status: 'cancelled', result: { firstKeptEntryId: 'not-written' } })
  ok(cancelled?.last?.status === 'cancelled' && contextFromRun(cancelled.last) === undefined, '明确取消的压缩不显示为失败或成功，也不移动上下文起点')
  ok(compactionStatusOf({}) === 'failed', '无 status：什么都没说 → failed（不许猜成功）')

  {
    const s = manualEnd({ result: { summary: 's', tokensBefore: 10 } })
    ok(s?.last?.status === 'completed', '手动压缩成功：识别为 completed')
    ok(s?.last?.reason === 'manual', '手动压缩成功：reason=manual')
  }
  {
    const s = manualEnd({ errorMessage: 'Compaction failed: Nothing to compact (session too small)' })
    ok(s?.last?.status === 'failed', '手动压缩失败：识别为 failed')
    ok(
      s?.last?.error === 'Compaction failed: Nothing to compact (session too small)',
      '手动压缩失败：原文保留（界面要能显示，不许静默）'
    )
  }
  {
    const s = manualEnd({ aborted: true })
    ok(s?.last?.status === 'cancelled', '中断：识别为 cancelled（不是失败）')
    ok(s?.last?.error === undefined, '中断：不编造错误信息')
  }
  {
    const s = reduceCompaction(start({ reason: 'threshold', startedAt: 3 }), {
      type: 'compaction_end',
      status: 'completed'
    })
    ok(s?.last?.reason === 'threshold', 'end 缺 reason 时沿用 start 的原因')
    ok(s?.last?.startedAt === 3, 'end 缺 reason 时仍沿用 start 的 startedAt')
  }
  {
    const first = reduceCompaction(EMPTY_COMPACTION_STATE, {
      type: 'compaction_end',
      reason: 'manual',
      status: 'completed'
    })
    const second = reduceCompaction(first, { type: 'compaction_start', reason: 'threshold' })
    ok(second?.last?.status === 'completed', '开始新一次压缩时，上一次的结果仍在 last')
    ok(second?.running?.reason === 'threshold', '开始新一次压缩时 running 是新的一次')
  }

  {
    const s = reduceCompaction(EMPTY_COMPACTION_STATE, {
      type: 'compaction_end',
      reason: 'threshold',
      result: { tokensBefore: 1596, estimatedTokensAfter: 160 }
    })
    ok(s?.last?.beforeTokens === 1596, 'end：从 result.tokensBefore 取压缩前 token')
    ok(s?.last?.afterTokens === 160, 'end：从 result.estimatedTokensAfter 取压缩后 token')
    ok(s?.last?.afterMeasured === undefined, 'end：压缩后 token 先记为估算')
  }
  {
    const running = start({ reason: 'threshold', startedAt: 500 })
    const s = reduceCompaction(running, { type: 'compaction_end', reason: 'threshold', result: { tokensBefore: 9000, estimatedTokensAfter: 2000, firstKeptEntryId: 'k1' } }, 900)
    ok(s?.last?.firstKeptEntryId === 'k1', 'end：记下保留范围的起点 firstKeptEntryId')
    const from = contextFromRun(s?.last)
    ok(from?.firstKeptEntryId === 'k1' && from?.compactedAt === 500, '上下文起点：保留起点 + 压缩开始时间')
    ok(contextFromRun({ status: 'failed', startedAt: 1 }) === undefined, '上下文起点：失败的压缩不算')
    const entry = contextFromEntry({ type: 'compaction', firstKeptEntryId: 'k2', timestamp: '2026-09-10T10:34:53.183Z' })
    ok(entry?.firstKeptEntryId === 'k2' && entry?.compactedAt === Date.parse('2026-09-10T10:34:53.183Z'), '会话文件里的压缩条目也能给出上下文起点')
    ok(contextFromEntry({ type: 'message' }) === undefined, '非压缩条目不给起点')
    const before = [{ id: 'a0', role: 'assistant', text: '', timestamp: 800, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: 0 } }]
    ok(measuredAfterCompaction(s.last, before) === null, '实测回填：压缩前的回复不算')
    const failed = [...before, { id: 'a1', role: 'assistant', text: '', error: 'x', timestamp: 950, usage: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: 0 } }]
    ok(measuredAfterCompaction(s.last, failed) === null, '实测回填：报错的回复不算')
    const after = [...failed, { id: 'a2', role: 'assistant', text: 'ok', timestamp: 960, usage: { input: 300, output: 50, cacheRead: 2400, cacheWrite: 100, totalTokens: 2850, cost: 0 } }]
    const measured = measuredAfterCompaction(s.last, after)
    ok(measured?.afterTokens === 2800 && measured?.afterMeasured === true, '实测回填：用压缩后第一次成功请求的输入（含缓存读写，不含输出）', measured)
    ok(measuredAfterCompaction(measured, after) === null, '实测回填：已实测的不再重复回填')
  }
  {
    const s = reduceCompaction(EMPTY_COMPACTION_STATE, {
      type: 'compaction_end',
      reason: 'manual',
      errorMessage: 'Compaction failed: Already compacted'
    })
    ok(s?.last?.beforeTokens === undefined, 'end：没有 result 时不留 beforeTokens（不编 0）')
  }

  {
    const running = start({ reason: 'manual' })
    const kept = clearStaleRunning(running, true)
    ok(kept === running, 'isCompacting=true 时不动 running')
    const after = clearStaleRunning({ running: running.running, last: null }, false)
    ok(after.running === null, 'isCompacting=false 时清掉残留的 running（防“永久正在压缩”）')
    const withLast = clearStaleRunning(
      { running: running.running, last: { status: 'completed', reason: 'manual' } },
      false
    )
    ok(withLast.last?.status === 'completed', '自愈不清 last（上次结果是事实）')
    const idle = clearStaleRunning(EMPTY_COMPACTION_STATE, false)
    ok(idle === EMPTY_COMPACTION_STATE, '本来就空闲时返回原对象（不制造无谓的状态变更）')
  }

  {
    const stamped = {
      running: { status: 'running', reason: 'manual', triggeredBy: 'policy', policyStage: 'compact' },
      last: null
    }
    const done = reduceCompaction(stamped, { type: 'compaction_end', result: {} })
    ok(done?.last?.triggeredBy === 'policy', '结束记录带着发起方（不然“工作集”会变回“手动”）')
    ok(done?.last?.policyStage === 'compact', '结束记录带着命中的线')
    const emergent = reduceCompaction(
      { running: { status: 'running', triggeredBy: 'policy', policyStage: 'emergency' }, last: null },
      { type: 'compaction_end', result: {} }
    )
    ok(emergent?.last?.policyStage === 'emergency', '兜底那条线也带得住')
    ok(reduceCompaction(EMPTY_COMPACTION_STATE, { type: 'compaction_end', result: {} })?.last?.policyStage === undefined, '用户自己压的一次不带这些字段')
  }

  console.log('\n--- N21-2 文案映射 ---')

  const reasonOf = (run) => view.compactionReasonText(t, run)
  ok(reasonOf({ status: 'running', reason: 'manual' }) === 'ctx.reasonManual', 'reason=manual → ctx.reasonManual')
  ok(
    reasonOf({ status: 'completed', reason: 'manual', triggeredBy: 'policy', policyStage: 'compact' }) ===
      'ctx.reasonPolicy',
    '砚发起的工作集压缩 → 「工作集」（不是「手动」）'
  )
  ok(
    reasonOf({ status: 'completed', reason: 'manual', triggeredBy: 'policy', policyStage: 'emergency' }) ===
      'ctx.reasonEmergency',
    '物理兜底触发 → 「物理兜底」'
  )
  ok(
    view.compactionSummary(t, { status: 'completed', reason: 'manual', triggeredBy: 'policy', policyStage: 'compact' }) ===
      'ctx.reasonPolicy · ctx.statusCompleted',
    '摘要里也用真实发起方'
  )
  ok(reasonOf({ status: 'running', reason: 'threshold' }) === 'ctx.reasonThreshold', 'reason=threshold → ctx.reasonThreshold')
  ok(reasonOf({ status: 'running', reason: 'overflow' }) === 'ctx.reasonOverflow', 'reason=overflow → ctx.reasonOverflow')
  ok(reasonOf({ status: 'running', reasonRaw: 'task-boundary' }) === 'task-boundary', '认不出的原因显示原文，不显示“未知”')
  ok(reasonOf({ status: 'running' }) === null, '连原文都没有时返回 null（界面不写这一段）')

  ok(view.compactionStatusText(t, 'completed') === 'ctx.statusCompleted', 'status=completed 文案')
  ok(view.compactionStatusText(t, 'declined') === 'ctx.statusDeclined', 'status=declined 文案（不是失败）')
  ok(view.compactionStatusText(t, 'failed') === 'ctx.statusFailed', 'status=failed 文案')
  ok(view.compactionStatusText(t, 'cancelled') === 'ctx.statusCancelled', 'status=cancelled 文案（不是失败）')

  ok(
    view.compactionSummary(t, { status: 'completed', reason: 'threshold' }) ===
      'ctx.reasonThreshold · ctx.statusCompleted',
    '摘要 = 原因 · 结局'
  )
  ok(
    view.compactionSummary(t, { status: 'failed', reasonRaw: 'task-boundary' }) ===
      'task-boundary · ctx.statusFailed',
    '摘要：原因认不出时用原文'
  )
  ok(
    view.compactionSummary(t, { status: 'declined' }) === 'ctx.statusDeclined',
    '摘要：没有原因时不拿“未知”占位'
  )

  ok(view.compactionTone({ status: 'completed' }) === 'ok', 'completed → ok')
  ok(view.compactionTone({ status: 'failed' }) === 'err', 'failed → err')
  ok(view.compactionTone({ status: 'declined' }) === 'warn', 'declined → warn（不是错误）')
  ok(view.compactionTone({ status: 'cancelled' }) === 'warn', 'cancelled → warn（不是错误）')

  ok(
    view.compactionRunningText(t, { status: 'running', reason: 'threshold' }) ===
      'ctx.compactingReason(ctx.reasonThreshold)',
    '进行中：带上原因与占位符替换'
  )
  ok(
    view.compactionRunningText(t, undefined) === 'status.compacting',
    '进行中：拿不到原因时退回短文案，不编原因'
  )

  ok(
    view.compactionElapsedText(t, { status: 'running', reason: 'threshold', startedAt: 1_000 }, 43_000) === 'ctx.compactingElapsed(42)',
    '耗时：进行中按 startedAt 给出已用整秒'
  )
  ok(
    view.compactionElapsedText(t, { status: 'running', startedAt: 1_000 }, 1_400) === null,
    '耗时：不足 1 秒不显示，避免一闪而过的 0 秒'
  )
  const completedRun = { status: 'completed', startedAt: 1_000, endedAt: 13_400 }
  ok(
    view.compactionElapsedText(t, completedRun, 42_900) === 'ctx.compactedElapsed(12)',
    '耗时：已完成用结束减开始，不随当前时间继续增加'
  )
  ok(
    view.compactionElapsedText(t, { ...completedRun, endedAt: 1_400 }) === 'ctx.compactedUnderSecond',
    '耗时：已完成且不足 1 秒时不写成 0 秒'
  )
  ok(
    [{ startedAt: undefined }, { endedAt: undefined }, { endedAt: 999 }, { endedAt: Infinity }, { status: 'failed' }]
      .every((overrides) => view.compactionElapsedText(t, { ...completedRun, ...overrides }, 42_900) === null),
    '耗时：缺少起止、时间无效或未成功完成时不显示'
  )
  ok(
    view.compactionElapsedText(t, { status: 'running' }, 42_900) === null,
    '耗时：上游没给 startedAt 时不编耗时'
  )

  ok(view.compactionTokensText({ status: 'completed', beforeTokens: 1596, afterTokens: 160, afterMeasured: true }) === '1.6k → 160', 'token 段：1.6k → 160')
  ok(view.compactionTokensText({ status: 'completed', beforeTokens: 160000, afterTokens: 20000, afterMeasured: true }) === '160k → 20k', 'token 段：大于 10k 不再保留一位小数')
  ok(view.compactionTokensText({ status: 'completed', beforeTokens: 800, afterTokens: 300, afterMeasured: true }) === '800 → 300', 'token 段：小于 1000 用原数')
  ok(view.compactionTokensText({ status: 'completed', beforeTokens: 1596, afterTokens: 160 }) === '1.6k → ≈160', 'token 段：压缩后还是估算时带 ≈')
  ok(view.compactionTokensText({ status: 'completed', beforeTokens: 100 }) === null, 'token 段：只有一端有数就不显示')
  ok(view.compactionTokensText({ status: 'failed' }) === null, 'token 段：失败时没有 token 段')

  console.log('\n--- C-2 压缩可观测性的两个派生量 ---')
  {
    const { compactionReclaimPercent, compactionReclaimText, compactionGrowthText } = view
    const completed = { status: 'completed', beforeTokens: 36_230, afterTokens: 18_400, afterMeasured: true }
    ok(compactionReclaimPercent(completed) === 49, `回收比例四舍五入到整数（${compactionReclaimPercent(completed)}）`)
    ok(compactionReclaimText(t, completed) === 'ctx.reclaimed(49)', '有前后 token 时给百分比')
    ok(compactionReclaimText(t, { ...completed, afterMeasured: undefined }) === 'ctx.reclaimedEstimate(49)', '压缩后只有估算时写「约回收」')

    ok(
      compactionReclaimPercent({ status: 'completed', beforeTokens: 1000, afterTokens: 1200 }) === 0,
      '压完反而更大（摘要比原文长）→ 0%，不显示负数'
    )
    ok(
      compactionReclaimPercent({ status: 'completed', afterTokens: 160 }) === null,
      '缺压缩前 token → 不能算比例'
    )
    ok(
      compactionReclaimPercent({ status: 'completed', beforeTokens: 0, afterTokens: 0 }) === null,
      '压缩前为 0 → 不能算比例（不能除零，也不能报 100%）'
    )
    ok(
      compactionReclaimText(t, { status: 'completed', beforeTokens: 1000 }) === 'ctx.reclaimPending',
      '没有压缩后 token 时写「回收待测」，不编百分比'
    )

    ok(
      compactionGrowthText(t, { status: 'completed', afterTokens: 1000, afterMeasured: true }, 12_000)?.startsWith('ctx.growthAfter('),
      '有当前用量时给「此后新增」'
    )
    ok(
      compactionGrowthText(t, { status: 'completed', afterTokens: 1000 }, 12_000) === null,
      '压缩后只有估算时不算「此后新增」（估算与实测不可直接相减）'
    )
    ok(
      compactionGrowthText(t, { status: 'completed', afterTokens: 12_000, afterMeasured: true }, 10_000) === null,
      '当前用量低于压缩后估算 → 不显示（不是“没新增”，是还没测准）'
    )
    ok(
      compactionGrowthText(t, { status: 'completed', afterTokens: 1000, afterMeasured: true }, undefined) === null,
      '当前用量未知（刚压完 pi 故意报 null）→ 不显示'
    )
    ok(
      compactionGrowthText(t, { status: 'completed', beforeTokens: 36_230 }, 99_999) === null,
      '缺压缩后 token → 不显示（没有基准就没有“新增”）'
    )
  }

  console.log('\n--- D21 项目信任判定 ---')

  ok(projectTrustedFrom({ 'c:\\work\\proj': true }, 'C:\\work\\proj') === true, '大小写与反斜杠差异不影响命中')
  ok(projectTrustedFrom({ 'c:/work/proj': true }, 'C:/work/proj/') === true, '末尾斜杠不影响命中')
  ok(projectTrustedFrom({ 'c:/work': true }, 'C:/work/proj') === true, '父目录受信任则子目录也算')
  ok(projectTrustedFrom({ 'c:/work': false }, 'C:/work/proj') === false, '父目录明确不信任 → false（不继续向上找）')
  ok(projectTrustedFrom({ 'c:/other': true }, 'C:/work/proj') === false, '只有别的目录受信任 → false')
  ok(projectTrustedFrom({}, 'C:/work/proj') === false, '没有 trust.json / 空表 → 未信任')
  ok(projectTrustedFrom(null, 'C:/work/proj') === false, 'trust.json 读不到 → 未信任（宁可不那么肯定）')
  ok(projectTrustedFrom([], 'C:/work/proj') === false, 'trust.json 是数组（脏数据）→ 未信任')
  ok(projectTrustedFrom({ 'd:/real/clone': false }, 'C:/link/clone', 'always', 'D:/real/clone') === false, '经链接打开时按真实路径记下的不信任仍生效，不落到默认信任')
  ok(projectTrustedFrom({ 'c:/link': true, 'd:/real/clone': false }, 'C:/link/clone', undefined, 'D:/real/clone') === false, '链接路径上层的信任盖不过真实路径上更近的不信任')
  ok(projectTrustedFrom({ 'd:/real/clone': true }, 'C:/link/clone', undefined, 'D:/real/clone') === true, '按真实路径信任过的目录经链接打开也算信任')
  ok(projectTrustedFrom({ 'c:/link': true, 'd:/real': false }, 'C:/link/clone', undefined, 'D:/real/clone') === false, '两边一样近时取不信任')
}

import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { importTestOutput } from './lib/test-bundle.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'

const temp = await mkdtemp(join(tmpdir(), 'yan-generation-timing-'))
const dataDir = join(temp, 'data')
process.env.YAN_DATA_DIR = dataDir
process.env.YAN_PI_DIR = join(temp, 'pi')

let checks = 0
const check = (condition, message, extra) => {
  assert.ok(condition, extra === undefined ? message : `${message}（${extra}）`)
  checks += 1
  console.log(`✓ ${message}`)
}
const near = (a, b, eps = 1) => Math.abs(a - b) <= eps
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

try {
  const outfile = join(process.cwd(), 'out', 'test', 'generation-timing.mjs')
  const mod = await importTestOutput({
    stdin: {
      contents: `
        export { generationTiming } from './src/shared/turn-timing'
        export { toolWaitSpans, waitSpansMs } from './src/shared/turns'
        export * as store from './src/main/turn-timing-store'
        export { TurnTimingTracker } from './src/main/turn-timing-tracker'
        export { ResourceCoordinator } from './src/main/interactive-resources'
        export { AgentController } from './src/main/agent'
        export { buildSubagentNotice, isSubagentNotice } from './src/shared/subagent-notice'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    outfile,
    external: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*'],
    plugins: [
      testModulePlugin('generation-timing-electron-boundary', {
        namespace: "gt-electron",
        imports: [[/^electron$/, 'electron']],
        load: () => ({
            contents: `
              export class BrowserWindow { constructor() { throw new Error('Native browser requires an Electron integration test') } }
              export const session = { fromPartition() { throw new Error('Native session requires an Electron integration test') } }
              export const app = { getLocale: () => 'zh-CN', getPath: () => process.cwd() }
            `,
            loader: 'js'
          })
      })
    ],
    logLevel: 'silent'
  })
  const { generationTiming, store, TurnTimingTracker, AgentController, toolWaitSpans, waitSpansMs, buildSubagentNotice, isSubagentNotice } = mod
  const noticeText = buildSubagentNotice({
    id: 'sub-1',
    task: '检查登录流程',
    status: 'done',
    isolation: 'controlled-cwd',
    model: 'gpt-x',
    result: { summary: '完成' }
  })

  console.log('\n--- 1. 一次请求的计时口径（纯函数）---')
  {
    const g = generationTiming({ startedMono: 1000, endedMono: 3000, firstContentMono: 1500 })
    check(g && g.durationMs === 2000, '请求时长 = message_start → message_end 的单调差', JSON.stringify(g))
    check(g.ttftMs === 500, 'TTFT = message_start → 首个真正内容的差', String(g.ttftMs))
    check(g.decodeMs === 1500, 'decodeMs = 首个真正内容 → message_end 的差', String(g.decodeMs))
    const separate = generationTiming({ startedMono: 0, firstContentMono: 1000, firstOutputMono: 9000, endedMono: 10000 })
    check(separate.decodeMs === 9000 && separate.outputDecodeMs === 1000, '正文生成窗口独立于前面的思考或摘要')
    check(near(g.ttftMs + g.decodeMs, g.durationMs, 1), 'TTFT + decode ≈ 请求时长（同一段墙钟不重叠）')

    const noFirst = generationTiming({ startedMono: 1000, endedMono: 3000 })
    check(noFirst.durationMs === 2000, '没有首个内容时仍给请求时长')
    check(noFirst.ttftMs === undefined && noFirst.decodeMs === undefined, '没有首个内容就不编 TTFT / decodeMs')

    check(generationTiming({ startedMono: Number.NaN, endedMono: 3000 }) === undefined, '起点 NaN → 不产出记录')
    check(generationTiming({ startedMono: 0, endedMono: Number.POSITIVE_INFINITY }) === undefined, '终点 Infinity → 不产出记录')
    const marked = generationTiming({ startedMono: 1000, endedMono: 3000, firstContentMono: 1500, startEvent: 'turn_start' })
    check(marked.startEvent === 'turn_start', '传入原生起点语义时原样带出 startEvent 标记')
    check(g.startEvent === undefined, '未传 startEvent 时不猜、不带标记（caller 必须明确）')
    const badFirst = generationTiming({ startedMono: 1000, endedMono: 3000, firstContentMono: Number.NaN })
    check(badFirst.ttftMs === undefined && badFirst.decodeMs === undefined, '首 token 非有限值 → 当作没有首 token')

    const reversed = generationTiming({ startedMono: 5000, endedMono: 4000, firstContentMono: 4500 })
    check(
      reversed.durationMs === 1 && reversed.ttftMs === 1 && reversed.decodeMs === 1,
      '时间倒挂钳到 ≥ 1ms，不出现 0 / 负数'
    )
  }

  console.log('\n--- 2. 生成计时落盘与按次序恢复（store）---')
  const base = {
    v: 1,
    logicalTurnId: 'm0',
    startedAt: 1000,
    endedAt: 5000,
    elapsedMs: 4000,
    terminalReason: 'completed',
    anchorId: 'm0',
    sourceIds: ['m1', 'm2', 'm3']
  }
  const g1 = { durationMs: 100, ttftMs: 20, decodeMs: 80, outputDecodeMs: 60 }
  const g2 = { durationMs: 200, ttftMs: 50, decodeMs: 150 }
  const g3 = { durationMs: 300, ttftMs: 90, decodeMs: 210 }
  const asst = (id, timing) => ({ id, role: 'assistant', text: id, ...(timing ? { generationTiming: timing } : {}) })
  const user = (id) => ({ id, role: 'user', text: id })

  {
    check(await store.appendTurnTiming(dataDir, 'sess-a', { ...base, generationTimings: [g1, g2, g3] }), '带生成计时的记录写入成功')
    const [rec] = await store.readTurnTimings(dataDir, 'sess-a')
    check(rec?.generationTimings?.length === 3, '生成计时原样读回（长度）', String(rec?.generationTimings?.length))
    check(JSON.stringify(rec.generationTimings[1]) === JSON.stringify(g2), '次序保留（第二条 = 第二个请求）', JSON.stringify(rec.generationTimings[1]))

    const messages = [user('m0'), asst('m1'), asst('m2'), asst('m3'), user('m4'), asst('m5')]
    const applied = store.applyTurnTimings(messages, [rec])
    check(JSON.stringify(applied[1].generationTiming) === JSON.stringify(g1), '重载后第一条请求拿回自己的计时')
    check(JSON.stringify(applied[2].generationTiming) === JSON.stringify(g2), '重载后第二条请求拿回自己的计时')
    check(JSON.stringify(applied[3].generationTiming) === JSON.stringify(g3), '重载后第三条请求拿回自己的计时')
    check(applied[5].generationTiming === undefined, '下一回合的请求不被污染')
    check(applied[0].generationTiming === undefined && applied[4].generationTiming === undefined, '用户消息不挂生成计时')
    check(applied[3].turnTiming?.elapsedMs === 4000, '整轮用时仍挂在最后一条助手消息上')
  }

  {
    const record = { ...base, generationTimings: [g1, g2] }
    const shifted = [user('m0'), asst('m7'), asst('m8')]
    const applied = store.applyTurnTimings(shifted, [record])
    check(
      JSON.stringify(applied[1].generationTiming) === JSON.stringify(g1) &&
        JSON.stringify(applied[2].generationTiming) === JSON.stringify(g2),
      '消息 id 漂移后仍按「本轮助手出现次序」挂（不拿 live id 索引）',
      `${JSON.stringify(applied[1].generationTiming)} / ${JSON.stringify(applied[2].generationTiming)}`
    )
  }

  {
    const record = { ...base, generationTimings: [g1, g2, g3] }
    const onlyOne = [user('m0'), asst('m1'), user('m9')]
    const applied = store.applyTurnTimings(onlyOne, [record])
    check(applied[1].generationTiming === undefined, '助手数量对不上时不挂生成计时（保持未知，不串消息）')
    check(applied[1].turnTiming?.elapsedMs === 4000, '数量对不上不影响整轮用时的恢复')
  }

  {
    const record = { ...base, generationTimings: [null, g2] }
    const applied = store.applyTurnTimings([user('m0'), asst('m1'), asst('m2')], [record])
    check(applied[1].generationTiming === undefined, '空位（无计时的请求）保持未知')
    check(JSON.stringify(applied[2].generationTiming) === JSON.stringify(g2), '空位之后的请求仍拿回自己的计时（没有错位）')
  }

  {
    const recA = { ...base, logicalTurnId: 'm0', sourceIds: ['m1'], generationTimings: [g1] }
    const recB = {
      ...base,
      logicalTurnId: 'm4',
      anchorId: 'm4',
      sourceIds: ['m5'],
      generationTimings: [g3],
      startedAt: 6000,
      endedAt: 9000,
      elapsedMs: 3000
    }
    const messages = [user('m0'), asst('m1'), user('m4'), asst('m5')]
    const applied = store.applyTurnTimings(messages, [recA, recB])
    check(
      JSON.stringify(applied[1].generationTiming) === JSON.stringify(g1) &&
        JSON.stringify(applied[3].generationTiming) === JSON.stringify(g3),
      '两个回合各挂各的生成计时，互不串线'
    )
  }

  {
    const legacy = {
      v: 1,
      logicalTurnId: 'm0',
      startedAt: 1000,
      endedAt: 2000,
      elapsedMs: 1000,
      terminalReason: 'completed',
      anchorId: 'm0',
      sourceIds: ['m1']
    }
    const applied = store.applyTurnTimings([user('m0'), asst('m1')], [legacy])
    check(applied[1].generationTiming === undefined, '旧记录缺生成计时 → 保持未知（不拿整轮墙钟冒充模型时间）')
    check(applied[1].turnTiming?.elapsedMs === 1000, '旧记录的整轮用时照常恢复')
  }

  {
    const stamped = (id, ts) => ({ ...asst(id), timestamp: ts })
    const record = { ...base, generationTimings: [g1, g2, g3], generationStamps: [101, 102, 103] }
    const reloaded = [user('m0'), stamped('x1', 101), stamped('x3', 103), user('m9')]
    const applied = store.applyTurnTimings(reloaded, [record])
    check(
      JSON.stringify(applied[1].generationTiming) === JSON.stringify(g1) &&
        JSON.stringify(applied[2].generationTiming) === JSON.stringify(g3),
      '带消息时间戳的记录按时间戳对号（数量对不上也不串到别的消息）',
      `${JSON.stringify(applied[1].generationTiming)} / ${JSON.stringify(applied[2].generationTiming)}`
    )
    const swapped = store.applyTurnTimings([user('m0'), stamped('y2', 102), stamped('y1', 101), stamped('y3', 103)], [record])
    check(
      JSON.stringify(swapped.slice(1).map((m) => m.generationTiming)) === JSON.stringify([g2, g1, g3]),
      '时间戳优先于出现次序'
    )
    const dupes = { ...base, generationTimings: [g1, g2], generationStamps: [7, 7] }
    const fallback = store.applyTurnTimings([user('m0'), stamped('z1', 7), stamped('z2', 8)], [dupes])
    check(
      JSON.stringify(fallback[1].generationTiming) === JSON.stringify(g1) &&
        JSON.stringify(fallback[2].generationTiming) === JSON.stringify(g2),
      '时间戳重复时不猜，回落到按次序对号'
    )
    const lengthMismatch = { ...base, generationTimings: [g1, g2], generationStamps: [1] }
    check(
      store.applyTurnTimings([user('m0'), stamped('w1', 1)], [lengthMismatch])[1].generationTiming === undefined,
      '时间戳与计时长度不一致时整组不用时间戳，数量也对不上则保持未知'
    )
  }

  {
    const raw = {
      ...base,
      logicalTurnId: 'g-bad',
      anchorId: 'm0',
      sourceIds: ['m1', 'm2', 'm3', 'm4', 'm5'],
      generationTimings: [
        g1,
        null,
        { durationMs: -5 },
        { durationMs: 'x' },
        { durationMs: 50, ttftMs: Number.POSITIVE_INFINITY }
      ]
    }
    await writeFile(join(dataDir, 'turn-timing', 'bad-gen.jsonl'), `${JSON.stringify(raw)}\n`, 'utf8')
    const [rec] = await store.readTurnTimings(dataDir, 'bad-gen')
    check(rec?.generationTimings?.length === 5, '坏条目仍保持数组长度（次序不错位）', String(rec?.generationTimings?.length))
    check(rec.generationTimings[1] === null && rec.generationTimings[2] === null && rec.generationTimings[3] === null, 'null / 负数 / 字符串被丢弃为空位')
    check(rec.generationTimings[4].durationMs === 50, '同一格里合法的 durationMs 保留')
    check(rec.generationTimings[4].ttftMs === undefined, '非有限的 ttftMs 被丢掉（不是 0，也不是编造值）')
    const applied = store.applyTurnTimings(
      [user('m0'), asst('m1'), asst('m2'), asst('m3'), asst('m4'), asst('m5')],
      [rec]
    )
    check(
      applied[1].generationTiming && applied[5].generationTiming && applied[2].generationTiming === undefined,
      '坏行恢复后合法位置仍按次序挂上'
    )
  }

  console.log('\n--- 3. 历史工具 start/end 从 waitSpans 恢复 ---')
  {
    const tool = (id, name, timing) => ({ id, name, args: {}, status: 'ok', ...(timing ?? {}) })
    const asstWithTools = (id, calls) => ({ id, role: 'assistant', text: id, toolCalls: calls })

    const parallel = {
      ...base,
      logicalTurnId: 'm0',
      anchorId: 'm0',
      sourceIds: ['m1'],
      waitSpans: [
        { id: 't1', name: 'bash', startedAt: 1000, endedAt: 3000 },
        { id: 't2', name: 'bash', startedAt: 2000, endedAt: 5000 }
      ]
    }
    const reloaded = store.applyTurnTimings(
      [user('m0'), asstWithTools('m1', [tool('t1', 'bash'), tool('t2', 'bash')])],
      [parallel]
    )
    check(
      reloaded[1].toolCalls[0].startedAt === 1000 && reloaded[1].toolCalls[0].endedAt === 3000,
      '重载后第一把工具拿回真实起止',
      JSON.stringify(reloaded[1].toolCalls[0])
    )
    check(
      reloaded[1].toolCalls[1].startedAt === 2000 && reloaded[1].toolCalls[1].endedAt === 5000,
      '重载后第二把并行工具也拿回起止（按 id + name 命中）'
    )
    check(
      waitSpansMs(toolWaitSpans(reloaded[1].toolCalls)) === 4000,
      '并行工具区间取并集，值正确（不把重叠段重复相加）',
      String(waitSpansMs(toolWaitSpans(reloaded[1].toolCalls)))
    )

    const liveFull = store.applyTurnTimings(
      [user('m0'), asstWithTools('m1', [tool('t1', 'bash', { startedAt: 10, endedAt: 20 })])],
      [parallel]
    )
    check(
      liveFull[1].toolCalls[0].startedAt === 10 && liveFull[1].toolCalls[0].endedAt === 20,
      '已有真实 live 起止的工具不被历史记录覆盖',
      JSON.stringify(liveFull[1].toolCalls[0])
    )
    const livePartial = store.applyTurnTimings(
      [user('m0'), asstWithTools('m1', [tool('t1', 'bash', { startedAt: 10 })])],
      [parallel]
    )
    check(
      livePartial[1].toolCalls[0].startedAt === 10 && livePartial[1].toolCalls[0].endedAt === 3000,
      '只有 live 起点时只补缺失的终点，起点保持原值',
      JSON.stringify(livePartial[1].toolCalls[0])
    )

    const recA = { ...parallel, logicalTurnId: 'm0', anchorId: 'm0', sourceIds: ['m1'] }
    const recB = {
      ...parallel,
      logicalTurnId: 'm2',
      anchorId: 'm2',
      sourceIds: ['m3'],
      waitSpans: [{ id: 't1', name: 'bash', startedAt: 7000, endedAt: 8000 }]
    }
    const twoTurns = store.applyTurnTimings(
      [user('m0'), asstWithTools('m1', [tool('t1', 'bash')]), user('m2'), asstWithTools('m3', [tool('t1', 'bash')])],
      [recA, recB]
    )
    check(
      twoTurns[1].toolCalls[0].startedAt === 1000 && twoTurns[3].toolCalls[0].startedAt === 7000,
      '不同回合的同一工具 id 各挂各的，不互相污染',
      `${twoTurns[1].toolCalls[0].startedAt} / ${twoTurns[3].toolCalls[0].startedAt}`
    )

    const lostAnchor = {
      ...parallel,
      anchorId: 'm-ghost',
      sourceIds: ['m1'],
      waitSpans: [{ id: 't1', name: 'bash', startedAt: 1000, endedAt: 3000 }]
    }
    const ghosted = store.applyTurnTimings(
      [user('m0'), asstWithTools('m1', [tool('t1', 'bash')])],
      [lostAnchor]
    )
    check(ghosted[1].turnTiming?.elapsedMs === 4000, '锚丢失时整轮用时仍按 sourceIds 回退恢复')
    check(
      ghosted[1].toolCalls[0].startedAt === undefined && ghosted[1].toolCalls[0].endedAt === undefined,
      '锚丢失的回退路径不补工具起止（保持未知，不串到别回合）'
    )

    const mismatched = store.applyTurnTimings(
      [user('m0'), asstWithTools('m1', [tool('t1', 'read')])],
      [parallel]
    )
    check(
      mismatched[1].toolCalls[0].startedAt === undefined && mismatched[1].toolCalls[0].endedAt === undefined,
      '锚定成功但工具 name 对不上 → 保持未知（id + name 才算同一条）'
    )

    const invalid = store.applyTurnTimings(
      [user('m0'), asstWithTools('m1', [tool('t1', 'bash'), tool('t2', 'bash')])],
      [
        {
          ...parallel,
          waitSpans: [
            { id: 't1', name: 'bash', startedAt: Number.NaN, endedAt: 3000 },
            { id: 't2', name: 'bash', startedAt: 5000, endedAt: 4000 }
          ]
        }
      ]
    )
    check(
      invalid[1].toolCalls[0].startedAt === undefined && invalid[1].toolCalls[1].startedAt === undefined,
      '非有限 / 时间倒挂的等待分段被丢弃，不写进工具行'
    )
  }

  console.log('\n--- 4. 同 run 快照后者胜、多 run 合并不重复 ---')
  {
    await store.appendTurnTiming(dataDir, 'sess-runs', {
      ...base,
      runId: 'run-1',
      logicalTurnId: 'm0',
      sourceIds: ['m1'],
      generationTimings: [g1],
      final: false
    })
    await store.appendTurnTiming(dataDir, 'sess-runs', {
      ...base,
      runId: 'run-1',
      logicalTurnId: 'm0',
      sourceIds: ['m1', 'm2'],
      elapsedMs: 4200,
      endedAt: 5200,
      generationTimings: [g1, g2],
      final: true
    })
    await store.appendTurnTiming(dataDir, 'sess-live', { ...base, runId: 'run-9', logicalTurnId: 'm0', sourceIds: ['m1'], generationTimings: [g1], final: false })
    check((await store.readTurnTimings(dataDir, 'sess-live')).length === 1, '没有收尾快照的 run 默认仍按中断显示')
    check((await store.readTurnTimings(dataDir, 'sess-live', 'run-9')).length === 0, '进行中的 run 只有未结束快照时整轮不带计时')
    const liveHidden = await store.readTurnTimings(dataDir, 'sess-runs', 'run-1')
    check(liveHidden.length === 1 && liveHidden[0].final !== false, '读取时跳过进行中 run 的未结束快照，不会被显示成已中断', JSON.stringify(liveHidden.map((r) => [r.runId, r.final])))
    const sameRun = await store.readTurnTimings(dataDir, 'sess-runs')
    check(sameRun.length === 1, '同一 run 的中途 + 收尾快照只出一个回合', String(sameRun.length))
    check(sameRun[0].generationTimings?.length === 2, '同一 run 取收尾快照（不是两次相加）', String(sameRun[0].generationTimings?.length))
    check(JSON.stringify(sameRun[0].generationTimings) === JSON.stringify([g1, g2]), '同一 run 后者胜，计时不重复')

    await store.appendTurnTiming(dataDir, 'sess-runs', {
      ...base,
      runId: 'run-2',
      logicalTurnId: 'm0',
      sourceIds: ['m3'],
      startedAt: 9000,
      endedAt: 11000,
      elapsedMs: 2000,
      generationTimings: [g3],
      final: true
    })
    const merged = await store.readTurnTimings(dataDir, 'sess-runs')
    check(merged.length === 1, '自动继续（第二个 run）归同一个逻辑回合', String(merged.length))
    check(
      JSON.stringify(merged[0].generationTimings) === JSON.stringify([g1, g2, g3]),
      '跨 run 的生成计时按时间顺序拼接，不重复也不丢失',
      JSON.stringify(merged[0].generationTimings)
    )
    check(merged[0].elapsedMs === 6200, '跨 run 的整轮用时仍相加（旧语义不变）', String(merged[0].elapsedMs))
    const applied = store.applyTurnTimings(
      [user('m0'), asst('m1'), asst('m2'), asst('m3')],
      merged
    )
    check(
      JSON.stringify(applied.slice(1).map((m) => m.generationTiming)) === JSON.stringify([g1, g2, g3]),
      '多 run 恢复后每条请求对号入座'
    )
  }

  {
    const begin = async (sessionId) => {
      const ctl = new AgentController({ push: () => {}, cwd: temp })
      ctl.state = { sessionId }
      const path = join(temp, `${sessionId}.txt`)
      await writeFile(path, 'original')
      ctl.handleEvent({ type: 'agent_start' })
      ctl.handleEvent({ type: 'turn_start' })
      ctl.handleEvent({ type: 'tool_execution_start', toolName: 'write', toolCallId: 'shared-id', args: { path } })
      return { ctl, path }
    }
    const changed = await begin('changed')
    const same = await begin('same')
    await writeFile(changed.path, 'modified content')
    for (const { ctl } of [changed, same]) {
      ctl.handleEvent({ type: 'tool_execution_end', toolName: 'write', toolCallId: 'shared-id', isError: false })
    }
    const [first] = changed.ctl.turn.tools.snapshot()
    const [second] = same.ctl.turn.tools.snapshot()
    check(first.outcome === 'ok' && first.fileStatus === 'modified' && second.outcome === 'ok' && second.fileStatus === 'unchanged',
      '两个任务复用工具 ID：同为成功返回，文件快照分别核实修改和未变')
    check(!JSON.stringify([first, second]).includes(temp) && !JSON.stringify(first).includes('modified content'), '工具观测不带路径与文件原文')
  }

  {
    const ctl = new AgentController({ push: () => {}, cwd: temp })
    ctl.state = { sessionId: 'cancel-tools', sessionFile: join(temp, 'cancel-tools.jsonl') }
    const emit = (type, data = {}) => ctl.handleEvent({ type, ...data })
    emit('agent_start')
    emit('turn_start')
    emit('message_start', { message: { role: 'assistant' } })
    emit('message_end', { message: { role: 'assistant', stopReason: 'toolUse', timestamp: 1 } })
    const tool = { toolName: 'read', toolCallId: 'waiting' }
    emit('tool_execution_start', tool)
    const gate = Promise.withResolvers()
    const inFlight = ctl.turn.tools.host(tool.toolCallId, () => gate.promise)
    emit('tool_execution_start', { ...tool, toolCallId: 'finished' })
    emit('tool_execution_end', { ...tool, toolCallId: 'finished', isError: false })
    await wait(12)
    const snapshot = ctl.turn.tools.snapshot()
    check(snapshot[0].outcome === 'pending' && snapshot[0].elapsedMs > 0, '在途工具快照显示截至当前的等待时长')
    ctl.turn.terminal = 'stopped'
    emit('agent_end', { willRetry: false })
    emit('agent_settled', { aborted: true })
    gate.resolve()
    await inFlight
    await ctl.turn.writeTail
    const [record] = await store.readTurnTimings(dataDir, 'cancel-tools')
    const [pending, done] = record.observations
    check(record.terminalReason === 'stopped' && pending.outcome === 'cancelled' && pending.elapsedMs >= snapshot[0].elapsedMs,
      '停止时即使缺少工具结束帧也能落盘取消和实际等待时长')
    check(done.outcome === 'ok' && pending.hostCalls === 1 && pending.hostMs === undefined && snapshot[0].outcome === 'pending',
      '取消不覆盖已完成结果，不伪造执行证据，也不改写之前的快照')
  }

  console.log('\n--- 5. TurnTimingTracker 把生成计时写进回合计时日志 ---')
  {
    const tracker = new TurnTimingTracker()
    tracker.elapsedMs = 2000
    tracker.taskId = 'offline-task'
    tracker.tools.attempt = 1
    tracker.tools.start('denied')
    tracker.tools.approval('denied', 'deny', 15)
    tracker.tools.end('denied', 'denied', 'unchanged')
    tracker.tools.end('denied', 'ok', 'modified')
    tracker.tools.attempt++
    tracker.tools.start('waiting')
    tracker.tools.start('free')
    const resources = new mod.ResourceCoordinator()
    const unlock = await resources.acquire('screen', 'owner')
    const blocked = tracker.tools.host('waiting', () => resources.acquire('screen', 'other'))
    await tracker.tools.host('free', async () => 'private tool output')
    await wait(10)
    unlock()
    ;(await blocked)()
    tracker.tools.end('waiting', 'ok')
    tracker.tools.end('free', 'error', 'unknown')
    tracker.runId = 'run-1'
    tracker.terminal = 'completed'
    tracker.messageIds = ['m1', 'm2']
    const messages = [user('m0'), asst('m1', g1), asst('m2', g2)]
    await tracker.persist(true, 'tracker.jsonl', messages)
    const [rec] = await store.readTurnTimings(dataDir, 'tracker')
    check(rec?.generationTimings?.length === 2, 'tracker 落盘带上两条请求的生成计时', String(rec?.generationTimings?.length))
    check(JSON.stringify(rec.generationTimings[0]) === JSON.stringify(g1), 'tracker 落盘的生成计时与消息一致', JSON.stringify(rec.generationTimings[0]))
    check(rec.taskId === 'offline-task' && rec.modelAttempts === 2, '计时段关联任务和模型轮次')
    const [denied, waiting, free] = rec.observations
    check(denied.attempt === 1 && denied.approvalMs === 15 && denied.approval === 'deny' && !denied.hostCalls && denied.hostMs === undefined &&
      denied.outcome === 'denied' && denied.fileStatus === 'unchanged', '拒绝没有宿主执行证据，重复结束不覆盖拒绝')
    check(waiting.attempt === 2 && waiting.resourceWaitMs > 0 && waiting.hostMs >= 0 &&
      free.hostMs >= 0 && free.resourceWaitMs === undefined, '并发宿主工具只给真正排队的调用记录资源等待')
    check(!JSON.stringify(rec).includes('private tool output'), '不保存调用原文')
    check(rec.anchorId === 'm0', '锚定用户消息（恢复时按它的回合找回次序）')

    const tracker2 = new TurnTimingTracker()
    tracker2.elapsedMs = 1000
    tracker2.runId = 'run-1'
    tracker2.messageIds = ['m1']
    await tracker2.persist(false, 'tracker-dup.jsonl', [user('m0'), asst('m1', g1)])
    tracker2.messageIds = ['m1', 'm2']
    tracker2.elapsedMs = 2500
    await tracker2.persist(true, 'tracker-dup.jsonl', [user('m0'), asst('m1', g1), asst('m2', g2)])
    const [dup] = await store.readTurnTimings(dataDir, 'tracker-dup')
    check(dup?.generationTimings?.length === 2, '中途 + 收尾快照合并成一条，不重复', String(dup?.generationTimings?.length))
    check(dup.elapsedMs === 2500, '收尾快照的用时覆盖中途值', String(dup.elapsedMs))

    const raw = await readFile(join(dataDir, 'turn-timing', 'tracker.jsonl'), 'utf8')
    check(raw.includes('"generationTimings"'), '生成计时确实写进了 turn-timing 日志')

    const trackerTokens = new TurnTimingTracker()
    trackerTokens.elapsedMs = 3000
    trackerTokens.runId = 'run-1'
    trackerTokens.terminal = 'completed'
    trackerTokens.messageIds = ['m1']
    trackerTokens.outputTokens = 1234
    await trackerTokens.persist(true, 'tracker-tokens.jsonl', [user('m0'), asst('m1', g1)])
    const [tokenRec] = await store.readTurnTimings(dataDir, 'tracker-tokens')
    check(tokenRec?.outputTokens === 1234, '收尾记录带上输出 token（不再先清空再读）', String(tokenRec?.outputTokens))

    const tracker3 = new TurnTimingTracker()
    tracker3.elapsedMs = 900
    tracker3.runId = 'run-1'
    tracker3.terminal = 'completed'
    tracker3.messageIds = ['m1', 'm2']
    await tracker3.persist(true, 'tracker-stamps.jsonl', [user('m0'), { ...asst('m1', g1), timestamp: 501 }, asst('m2', g2)])
    const [stampRec] = await store.readTurnTimings(dataDir, 'tracker-stamps')
    check(
      JSON.stringify(stampRec?.generationStamps) === JSON.stringify([501, null]),
      'tracker 按请求写入消息时间戳，缺的位置写 null',
      JSON.stringify(stampRec?.generationStamps)
    )
  }

  console.log('\n--- 6. 假事件驱动 streaming：start / update / end / flush ---')
  {
    const pushes = []
    const ctl = new AgentController({ push: (m) => pushes.push(m), cwd: process.cwd() })
    const emit = (e) => ctl.handleEvent(e)
    const updates = () => pushes.filter((m) => m.ch === 'msg-update')
    const lastUpdate = () => updates().at(-1)

    emit({ type: 'turn_start' })
    emit({ type: 'message_start', message: { role: 'assistant' } })
    const addPush = pushes.find((m) => m.ch === 'msg-add')
    const idA = addPush.payload.id
    check(!!addPush, 'message_start 推了 msg-add')

    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '' }, usage: { output: 10 } })
    await wait(40)
    const afterEmpty = lastUpdate()
    check(
      afterEmpty?.payload.patch.generationTiming?.durationMs >= 1,
      '空 delta 不产生首 token，但仍给出真实的 durationMs'
    )
    check(
      afterEmpty.payload.patch.generationTiming.ttftMs === undefined &&
        afterEmpty.payload.patch.generationTiming.decodeMs === undefined,
      '没有真正内容时 flush 不编 TTFT / decodeMs'
    )

    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '你好' }, usage: { output: 30 } })
    await wait(40)
    const afterContent = lastUpdate()
    check(
      afterContent.payload.id === idA && afterContent.payload.patch.generationTiming.ttftMs >= 1,
      '首个真正内容到达后 flush 给出 TTFT',
      JSON.stringify(afterContent.payload.patch.generationTiming)
    )
    check(
      afterContent.payload.patch.generationTiming.startEvent === 'turn_start',
      '拿到原生 turn_start 时 GT 带 startEvent 标记（duration 也是请求起点口径）'
    )
    check(
      afterContent.payload.patch.generationTiming.decodeMs >= 1,
      'flush 同时给出解码时长（首 token → 当前）'
    )

    emit({
      type: 'message_end',
      message: { role: 'assistant', text: '你好', usage: { output: 40 }, stopReason: 'stop', timestamp: 1 }
    })
    const endPatch = lastUpdate().payload.patch
    check(lastUpdate().payload.id === idA, '收尾补丁仍然指向同一条请求消息')
    const genA = endPatch.generationTiming
    check(
      genA && genA.durationMs >= 1 && genA.ttftMs >= 1 && genA.decodeMs >= 1,
      'message_end 的 generationTiming 三个字段齐全',
      JSON.stringify(genA)
    )
    check(near(genA.ttftMs + genA.decodeMs, genA.durationMs, 2), '收尾时 TTFT + decode ≈ 请求时长')

    emit({ type: 'turn_start' })
    emit({ type: 'message_start', message: { role: 'assistant' } })
    const idB = pushes.filter((m) => m.ch === 'msg-add').at(-1).payload.id
    emit({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', id: 't1', toolName: 'bash' } })
    await wait(30)
    check(lastUpdate().payload.patch.generationTiming.ttftMs >= 1, 'toolcall_start 被当成首个真正内容（TTFT 有值）')
    emit({
      type: 'message_end',
      message: { role: 'assistant', usage: { output: 5 }, stopReason: 'stop', timestamp: 2 }
    })
    check(lastUpdate().payload.id === idB && lastUpdate().payload.patch.generationTiming.ttftMs >= 1, '工具调用请求收尾也有完整计时')
    check(lastUpdate().payload.patch.generationTiming.outputDecodeMs >= 1, '工具参数属于模型输出，有独立输出计时')

    emit({ type: 'turn_start' })
    emit({ type: 'message_start', message: { role: 'assistant' } })
    emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'summary' } })
    const idSummary = pushes.filter((m) => m.ch === 'msg-add').at(-1).payload.id
    await wait(40)
    check(lastUpdate().payload.patch.generationTiming.outputDecodeMs === undefined, '思考摘要不会提前启动正文计时')
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'answer' } })
    await wait(30)
    emit({ type: 'message_end', message: { role: 'assistant', usage: { output: 1387, reasoning: 1248 }, stopReason: 'stop' } })
    const separated = lastUpdate().payload.patch.generationTiming
    check(separated.outputDecodeMs >= 1 && separated.outputDecodeMs < separated.decodeMs, '真实事件链保留思考与正文各自的生成窗口')

    emit({ type: 'turn_start' })
    emit({ type: 'message_start', message: { role: 'assistant' } })
    const idC = pushes.filter((m) => m.ch === 'msg-add').at(-1).payload.id
    emit({ type: 'message_end', message: { role: 'assistant', usage: { output: 0 }, stopReason: 'stop', timestamp: 3 } })
    const genC = lastUpdate().payload.patch.generationTiming
    check(lastUpdate().payload.id === idC, '第三次请求的收尾补丁归属正确')
    check(
      genC && genC.durationMs >= 1 && genC.ttftMs === undefined && genC.decodeMs === undefined,
      '没有首个内容的请求只给 durationMs（无首 token 不编 TTFT / decode）',
      JSON.stringify(genC)
    )

    emit({ type: 'message_start', message: { role: 'assistant' } })
    const idD = pushes.filter((m) => m.ch === 'msg-add').at(-1).payload.id
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '回退' }, usage: { output: 7 } })
    await wait(30)
    emit({ type: 'message_end', message: { role: 'assistant', usage: { output: 7 }, stopReason: 'stop', timestamp: 4 } })
    const genD = lastUpdate().payload.patch.generationTiming
    check(lastUpdate().payload.id === idD, '回退请求的收尾补丁归属正确')
    check(genD && genD.startEvent === undefined, '回退起点不带 turn_start 标记')
    check(genD.durationMs >= 1, '回退仍给真实的 duration 下限')
    check(genD.ttftMs === undefined, '回退不保存伪 TTFT（不含请求准备 / 网络等待）')
    check(genD.decodeMs >= 1, '回退仍给真实的 decodeMs（首内容 → 结束）')

    const finalIds = updates()
      .filter((m) => m.payload.patch.text !== undefined)
      .map((m) => m.payload.id)
    check(new Set([idA, idB, idC, idD]).size === 4, '四个 assistant 请求拿到四个不同的消息 id')
    check(finalIds.every((id) => [idA, idB, idSummary, idC, idD].includes(id)), '收尾补丁没有挂到别的不存在的消息上')
  }

  console.log('\n--- 7. 原生 turn_start 作请求准备起点：duration/ttft 含等待，decode 不含 ---')
  {
    const pushes = []
    const ctl = new AgentController({ push: (m) => pushes.push(m), cwd: process.cwd() })
    const emit = (e) => ctl.handleEvent(e)
    const lastUpdate = () => pushes.filter((m) => m.ch === 'msg-update').at(-1)

    emit({ type: 'turn_start' })
    await wait(500)
    emit({ type: 'message_start', message: { role: 'assistant' } })
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '内容' }, usage: { output: 5 } })
    emit({ type: 'message_end', message: { role: 'assistant', usage: { output: 5 }, stopReason: 'stop', timestamp: 1 } })
    const g = lastUpdate().payload.patch.generationTiming
    check(g.startEvent === 'turn_start', 'GT 带原生起点标记', JSON.stringify(g))
    check(g.durationMs >= 450, 'duration 包含请求准备 / header 等待（>=450ms）', String(g.durationMs))
    check(g.ttftMs >= 450, 'TTFT 也从请求准备起点算（含等待）', String(g.ttftMs))
    check(g.decodeMs < 450, 'decode 只从首内容到结束，不含等待', String(g.decodeMs))

    emit({ type: 'message_start', message: { role: 'assistant' } })
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'x' }, usage: { output: 5 } })
    emit({ type: 'message_end', message: { role: 'assistant', usage: { output: 5 }, stopReason: 'stop', timestamp: 2 } })
    const fb = lastUpdate().payload.patch.generationTiming
    check(fb.startEvent === undefined && fb.ttftMs === undefined, '缺原生 turn_start 的回退不保存伪 TTFT', JSON.stringify(fb))
    check(fb.decodeMs >= 1, '回退仍有 decodeMs')
  }

  console.log('\n--- 8. 同一 native run 内消费官方通知：旧段冻结 final / 新段独立 / 恢复配对 ---')
  {
    const byIdOf = (list) => new Map(list.map((m) => [m.id, m]))

    const runScenario = async (sessionName, oldCount) => {
      const ctl = new AgentController({ push: () => {}, cwd: process.cwd() })
      ctl.state = { sessionFile: join(temp, sessionName) }
      const emit = (e) => ctl.handleEvent(e)
      emit({ type: 'agent_start' })
      const run1 = ctl.turn.runId
      emit({ type: 'turn_start' })
      emit({ type: 'message_start', message: { role: 'user', content: '原始问题' } })
      for (let i = 0; i < oldCount; i += 1) {
        if (i > 0) emit({ type: 'turn_start' })
        emit({ type: 'message_start', message: { role: 'assistant' } })
        emit({ type: 'message_end', message: { role: 'assistant', usage: { output: 5 + i }, stopReason: 'stop', timestamp: 1 } })
      }
      emit({ type: 'turn_start' })
      emit({ type: 'message_start', message: { role: 'user', content: noticeText } })
      const pendingKept = ctl.pendingRequestMono !== undefined
      emit({ type: 'message_start', message: { role: 'assistant' } })
      emit({ type: 'message_end', message: { role: 'assistant', usage: { output: 9 }, stopReason: 'stop', timestamp: 2 } })
      await ctl.persistTurnTiming()
      const records = await store.readTurnTimings(dataDir, sessionName.replace(/\.jsonl$/, ''))
      return { ctl, run1, pendingKept, records }
    }

    for (const oldCount of [2, 1]) {
      const { ctl, run1, pendingKept, records } = await runScenario(`native-notice-${oldCount}.jsonl`, oldCount)
      check(isSubagentNotice(noticeText), '构造的官方通知能被 isSubagentNotice 识别')
      check(records.length === 2, `旧段 ${oldCount} 条助手：旧 / 新两条逻辑回合`, String(records.length))
      const oldRec = records.find((r) => r.anchorId === 'm0')
      const newRec = records.find((r) => r.anchorId !== 'm0')
      check(!!oldRec && !!newRec, '旧段锚在通知前最后一条真实 user（m0），新段锚在通知')
      check(oldRec.final === true && oldRec.terminalReason === 'completed', '旧段以 final=true / completed 冻结，不遗留误 interrupted')
      check(newRec.final === true && newRec.terminalReason === 'completed', '新段也正常收尾')
      check(oldRec.runId === run1 && newRec.runId !== run1, '新段换独立 runId（不同 run 用时相加而非后者胜）')
      check(
        oldRec.sourceIds.length === oldCount && oldRec.generationTimings?.length === oldCount,
        `旧段真实恢复 ${oldCount}/${oldCount} 条 gt`,
        JSON.stringify(oldRec.sourceIds)
      )
      check(oldRec.generationTimings.every((gt) => gt && gt.startEvent === 'turn_start'), '旧段每条 gt 都带原生起点标记')
      check(newRec.sourceIds.length === 1 && newRec.generationTimings?.length === 1, '新段恢复 1/1 条 gt')
      check(pendingKept, '通知分段后 pendingRequestMono 未被清掉（新请求 GT 起点不丢）')

      const stripped = ctl.messages.map((m) => ({ ...m, generationTiming: undefined, turnTiming: undefined }))
      const applied = byIdOf(store.applyTurnTimings(stripped, records))
      const assistants = ctl.messages.filter((m) => m.role === 'assistant')
      const oldAssistants = assistants.slice(0, oldCount)
      const newAssistant = assistants[oldCount]
      const oldLast = oldAssistants[oldAssistants.length - 1]
      check(
        applied.get(newAssistant.id).turnTiming?.elapsedMs === newRec.elapsedMs,
        '新段 elapsed 独立，等于新段记录值',
        String(newRec.elapsedMs)
      )
      check(
        applied.get(oldLast.id).turnTiming?.elapsedMs === oldRec.elapsedMs &&
          applied.get(oldLast.id).turnTiming?.terminalReason === 'completed',
        '旧段 elapsed 冻结在旧段记录值且为 completed（不含新段）',
        String(oldRec.elapsedMs)
      )
      check(
        oldAssistants.every((m, i) => applied.get(m.id).generationTiming?.durationMs === oldRec.generationTimings[i].durationMs),
        '旧段每条助手按次序恢复自己的 gt'
      )
      check(
        applied.get(newAssistant.id).generationTiming?.durationMs === newRec.generationTimings[0].durationMs,
        '新段助手恢复自己的 gt'
      )
      const noticeId = ctl.messages.find((m) => isSubagentNotice(m.text)).id
      check(applied.get(noticeId)?.turnTiming === undefined, '通知消息本身不挂计时')
      check(applied.get(noticeId) !== undefined, `重载历史里通知 id ${noticeId} 存在`)
    }

    const ctl3 = new AgentController({ push: () => {}, cwd: process.cwd() })
    ctl3.state = { sessionFile: join(temp, 'native-ordinary.jsonl') }
    const emit3 = (e) => ctl3.handleEvent(e)
    emit3({ type: 'agent_start' })
    const runA = ctl3.turn.runId
    emit3({ type: 'turn_start' })
    emit3({ type: 'message_start', message: { role: 'assistant' } })
    emit3({ type: 'message_end', message: { role: 'assistant', usage: { output: 1 }, stopReason: 'stop', timestamp: 1 } })
    emit3({ type: 'message_start', message: { role: 'user', content: '普通插话，不是通知' } })
    check(ctl3.turn.runId === runA, '普通用户 steer 不切段（runId 不变）')
    check(ctl3.turn.messageIds.length === 1, '普通用户 steer 不重置段内归属')

    const settled = []
    const ctl4 = new AgentController({ push: m => { if (m.ch === 'turn-settled') settled.push(m.payload) }, cwd: process.cwd() })
    ctl4.state = { sessionFile: join(temp, 'native-retry.jsonl') }
    const emit4 = (e) => ctl4.handleEvent(e)
    emit4({ type: 'agent_start' })
    const retryTask = ctl4.state.taskId
    const retryRun = ctl4.turn.runId
    const retryStart = ctl4.turn.startedMono
    emit4({ type: 'turn_start' })
    emit4({ type: 'message_start', message: { role: 'assistant' } })
    emit4({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'overloaded', timestamp: 11 } })
    check(ctl4.turn.terminal === 'failed', '失败的尝试先记为 failed')
    emit4({ type: 'agent_end', willRetry: true, messages: [] })
    emit4({ type: 'agent_start' })
    check(retryTask && retryTask === ctl4.state.taskId, '同一任务重试不换任务标识')
    check(ctl4.turn.runId === retryRun, '自动重试不换 runId（本轮用时不被重置）')
    check(ctl4.turn.startedMono === retryStart, '自动重试保留本轮起点')
    check(ctl4.turn.messageIds.length === 1, '自动重试保留失败尝试的归属')
    check(ctl4.turn.terminal === 'completed', '重试继续后不残留 failed')
    emit4({ type: 'agent_end', messages: [] })
    emit4({ type: 'agent_settled' })
    emit4({ type: 'agent_settled' })
    check(settled.length === 1 && settled[0].taskId === retryTask, '重复终态不会再次结算，通知保留原任务身份')
    emit4({ type: 'agent_start' })
    const currentTask = ctl4.state.taskId
    check(currentTask && currentTask !== retryTask, '下一次开始分配新的任务标识')
    const rejected = await ctl4.abort(undefined, retryTask)
    check(rejected.error && ctl4.state.taskId === currentTask && ctl4.agentRunning, '旧停止请求不能结束下一任务')
    check(!(await ctl4.steer('late', undefined, undefined, retryTask)).ok, '旧插话不能进入下一任务')
    check(ctl4.turn.runId !== retryRun, '新的一轮仍换 runId')
  }

  console.log('\n--- 9. 旧段异步写入不反置新段 persisted（新段中途快照不被吞） ---')
  {
    const t = new TurnTimingTracker()
    t.runId = 'run-1'
    t.messageIds = ['m1']
    t.elapsedMs = 100
    const p1 = t.persist(true, 'race.jsonl', [user('m0'), asst('m1', g1)])
    t.messageIds = []
    t.elapsedMs = undefined
    t.persisted = false
    t.runId = 'run-2'
    await p1
    check(t.persisted === false, '旧段写入完成后不把新段 persisted 反置为 true')
    t.messageIds = ['m2']
    t.elapsedMs = 50
    await t.persist(false, 'race.jsonl', [user('m0'), asst('m1', g1), asst('m2', g2)])
    const raw = await readFile(join(dataDir, 'turn-timing', 'race.jsonl'), 'utf8')
    const lines = raw.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    check(lines.length === 2 && lines[1].runId === 'run-2', '新段第一条中途快照照常写入（旧段写入没吞它）', String(lines.length))
  }

  console.log(`\n生成计时定向检查：${checks} 项通过（现场编译 / 假事件 / 临时目录，不代替真实模型验收）`)
} finally {
  await rm(temp, { recursive: true, force: true })
}

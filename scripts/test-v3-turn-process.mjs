#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createTestReport, testGroup as group } from './lib/test-report.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { writeFile } from 'node:fs/promises'

import { join, resolve, normalize } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { bundleNeutralTest } from './lib/test-bundle.mjs'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const posix = (p) => p.replace(/\\/g, '/')
const abs = (rel) => normalize(resolve(ROOT, rel))

const { report: reportCounts, ok } = createTestReport()
async function loadModule() {
  return withTestDir('v3-turn-process-', async (outdir) => {
    const entry = join(outdir, 'entry.ts')
    const session = posix(abs('src/renderer/src/features/session'))
    await writeFile(entry, [
      `export * from '${session}/turn-process.ts'`,
      `export { buildProcessFindableText } from '${session}/process-findable.ts'`,
      `export { settleHeldActivity } from '${session}/live-activity.ts'`
    ].join('\n'))
    const outfile = join(outdir, 'turn-process.mjs')
    await bundleNeutralTest({
      entryPoints: [entry],
      write: true,
      outfile,
      logLevel: 'silent'
    })
    return await import(pathToFileURL(posix(outfile)).href)
  })
}

const text = (id, body, hasTools = true) => ({ id, text: body, hasTools })
const tool = (id, name, status = 'ok', extra = {}) => ({ id, name, status, args: {}, ...extra })

function seg(id, { commentary = [], tools = [], artifacts, response = null, thinking = '', thinkingMs, thinkingLive = false } = {}) {
  return {
    id,
    sourceMessageId: `m-${id}`,
    runId: null,
    thinking,
    ...(thinkingMs ? { thinkingMs } : {}),
    thinkingLive,
    tools,
    ...(artifacts ? { artifacts } : {}),
    texts: [...commentary, ...(response ? [response] : [])],
    response,
    commentary
  }
}

const mod = await loadModule()
const { splitTurnProcess, spreadProcess, spreadEndsInGroup, processGroupArtifacts, inlineProcessArtifactIds, mergeQuietSegments, pickLiveSegments, segmentSteps, processSummary, liveProcessCaption, processFailuresAlert, lineDelta, estimateCallLines, buildProcessFindableText, settleHeldActivity } = mod

group('只有回复：没有过程行，行为与原来一致')
{
  const R = text('r1', '结论', false)
  const out = splitTurnProcess([seg('s0', { response: R })])
  ok(out.process.length === 0, '过程行为空', out.process.length)
  ok(out.reply?.response?.id === 'r1', '回复保留', out.reply?.response?.id)
  ok(out.tail.length === 0, '没有尾部段', out.tail.length)
}

group('收尾卡片前后的多条正文都可读')
{
  const out = splitTurnProcess([
    seg('before-wrap', { response: text('long-reply', '完整交付与文件地址') }),
    seg('after-wrap', { response: text('short-reply', '请决定下一步') })
  ])
  ok(out.leadReplies.map((segment) => segment.response.text).join() === '完整交付与文件地址' && out.earlierReplies.length === 0, '保留卡片前的正文（没有工具，排在过程之前）', out)
  ok(out.reply.response.text === '请决定下一步' && out.process.length === 0, '末条回复保留且前文不藏入过程区', out)
}

group('搜索卡片不进入运行中的旧步骤折叠区')
{
  const out = pickLiveSegments([
    seg('web-old', { tools: [{ ...tool('web-call', 'web_search'), args: { query: 'fixture' } }] }),
    ...Array.from({ length: 5 }, (_, i) => seg(`normal-${i}`, { tools: [tool(`read-${i}`, 'read')] }))
  ])
  ok(out.shown.some((segment) => segment.id === 'web-old'), '较早的搜索步骤仍在正文过程区可见', out.shown.map((segment) => segment.id))
}

group('旁白 + 工具 + 回复：旁白与工具进过程行，回复在最后')
{
  const out = splitTurnProcess([
    seg('s0', { commentary: [text('c0', '我先看看目录')], tools: [tool('t1', 'bash')] }),
    seg('s1', { commentary: [text('c1', '顶层结构已看到一半')], tools: [tool('t2', 'read')] }),
    seg('s2', { response: text('r1', '完成') })
  ])
  ok(out.process.length === 2, '过程行两段（两组工具各一段）', out.process.length)
  ok(out.process.map((s) => s.id).join() === 's0,s1', '过程段保持原顺序', out.process.map((s) => s.id))
  ok(out.reply?.response?.text === '完成', '回复为最后的正式回复', out.reply?.response?.text)
  ok(out.reply.tools.length === 0 && out.reply.commentary.length === 0, '回复段只留正文', out.reply)
  ok(out.tail.length === 0, '没有尾部段', out.tail.length)
}

group('只有工具（运行中）：全部进过程行，没有回复')
{
  const out = splitTurnProcess([
    seg('s0', { tools: [tool('t1', 'bash', 'running')] }),
    seg('s1', { tools: [tool('t2', 'grep', 'ok'), tool('t3', 'read', 'pending')] })
  ])
  ok(out.reply === null, '没有回复', out.reply)
  ok(out.process.length === 2, '工具段全部进过程行', out.process.length)
  ok(out.process[1].tools.map((call) => call.id).join() === 't2,t3', '过程段保留工具顺序', out.process[1].tools.map((call) => call.id))
}

group('回复段自身带的解说与工具：归入过程行，回复段只留正文')
{
  const out = splitTurnProcess([
    seg('s0', { commentary: [text('c0', '先读文件')], tools: [tool('t1', 'read')], response: text('r1', '读完了') })
  ])
  ok(out.process.length === 1 && out.process[0].response === null, '过程段去掉回复', out.process)
  ok(out.process[0].commentary[0]?.id === 'c0' && out.process[0].tools[0]?.id === 't1', '过程段保留解说与工具', out.process[0])
  ok(out.reply?.response?.id === 'r1' && out.reply.tools.length === 0, '回复段只留正文', out.reply)
}

group('回复之后仍有的段：原样留在 tail，不进过程行')
{
  const out = splitTurnProcess([
    seg('s0', { commentary: [text('c0', '先看')], tools: [tool('t1', 'bash')] }),
    seg('s1', { response: text('r1', '这是回复') }),
    seg('s2', { tools: [tool('t2', 'bash')] })
  ])
  ok(out.reply?.response?.id === 'r1', '回复仍是最后一个正式回复', out.reply?.response?.id)
  ok(out.process.map((s) => s.id).join() === 's0', '过程只含回复之前的段', out.process.map((s) => s.id))
  ok(out.tail.length === 1 && out.tail[0].id === 's2', '回复之后的工具留在 tail', out.tail.map((s) => s.id))
}

group('正文断组与空过程（汇总文案移到 tool-run-model，见 test-tool-run-model）')
{
  const merged = mergeQuietSegments([
    seg('q0', { commentary: [text('k0', '先看')], tools: [tool('a', 'read')] }),
    seg('q1', { tools: [tool('b', 'bash')] }),
    seg('q2', { commentary: [text('k2', '再改')], tools: [tool('c', 'edit')] }),
    seg('q3', { tools: [tool('d', 'bash')] })
  ])
  ok(merged.map((s) => s.id).join() === 'q0,q2', '没有正文隔开的相邻工具段合并', merged.map((s) => s.id))
  ok(merged[0].tools.map((c) => c.id).join() === 'a,b' && merged[1].tools.map((c) => c.id).join() === 'c,d', '正文把工具分成两段', merged.map((s) => s.tools.map((c) => c.id)))
  const empty = splitTurnProcess([])
  ok(empty.process.length === 0 && empty.reply === null && empty.tail.length === 0, '空回合不出过程也没有回复', empty)
}

group('推理按段留在过程里：排在同段工具之前，回复段的推理排在最后')
{
  const out = splitTurnProcess([
    seg('s0', { thinking: '先看目录', thinkingMs: 800, tools: [tool('t1', 'bash')] }),
    seg('s1', { thinking: '再问用户', thinkingMs: 1200, tools: [tool('t2', 'question')] }),
    seg('s2', { thinking: '收尾', response: text('r1', '完成') })
  ])
  ok(out.process.map((s) => s.id).join() === 's0,s1,s2', '回复段只有推理时也进过程行尾部', out.process.map((s) => s.id))
  ok(out.process[2].response === null && out.process[2].thinking === '收尾', '过程里的回复段只留推理', out.process[2])
  ok(out.reply?.thinking === '' && out.reply?.response?.id === 'r1', '回复不再带推理', out.reply)
  const merged = mergeQuietSegments(out.process)
  ok(merged.map((s) => s.id).join() === 's0,s2', '相邻工具段仍合并，推理单独成段不并入', merged.map((s) => s.id))
  ok(merged[0].thinking === '先看目录\n\n再问用户' && merged[0].thinkingMs === 2000, '合并段的推理按原顺序拼接、用时相加', merged[0])
  const live = splitTurnProcess([
    seg('l0', { thinking: '想', tools: [tool('t1', 'bash')] }),
    seg('l1', { thinking: '还在想', thinkingLive: true })
  ])
  ok(live.process.map((s) => s.id).join() === 'l0,l1', '运行中只有推理的最新段排在最后', live.process.map((s) => s.id))
  const steps = segmentSteps(merged[0])
  ok(steps[0].kind === 'thinking' && steps[0].thinking.text === '先看目录', '首段推理排在全部工具之前', steps)
  ok(steps.slice(1).map((s) => s.kind === 'tools' ? s.tools.map((c) => c.id).join('+') : s.kind === 'notes' ? 'note:' + s.notes.map((n) => n.id).join('+') : 'think:' + s.thinking.text).join(' > ') === 't1 > think:再问用户 > t2', '合并后第二段推理排在它自己的工具之前、前一段工具之后', steps)
  const inner = segmentSteps({
    ...seg('i0', { tools: [tool('a', 'bash'), tool('b', 'read'), tool('c', 'read')] }),
    thinking: '一\n\n二\n\n三',
    thinkingLive: true,
    thinkingParts: [{ text: '一', at: 0 }, { text: '二', at: 1, ms: 300 }, { text: '三', at: 3, ms: 200, startedAt: 1700000000000 }]
  })
  ok(inner.map((s) => s.kind === 'tools' ? s.tools.map((c) => c.id).join('+') : s.kind === 'notes' ? 'note:' + s.notes.map((n) => n.id).join('+') : 'think:' + s.thinking.text).join(' > ') === 'think:一 > a > think:二 > b+c > think:三', '同一段内多次推理按工具位置穿插', inner)
  ok(inner.at(-1).thinking.live === true && inner[2].thinking.live === false && inner[0].thinking.live === false, '只有最后一段推理标为进行中', inner)
  ok(inner.at(-1).thinking.startedAt === 1700000000000, '运行中思考保留宿主起点，重挂后不从零计时')
  const narrated = segmentSteps({
    ...seg('n0', { commentary: [{ ...text('k1', '开始修复'), at: 1 }], tools: [tool('a', 'bash'), tool('b', 'bash')] }),
    thinking: '先读\n\n再改',
    thinkingParts: [{ text: '先读', at: 0 }, { text: '再改', at: 1 }]
  })
  ok(narrated.map((s) => s.kind === 'tools' ? s.tools.map((c) => c.id).join('+') : s.kind === 'notes' ? 'note:' + s.notes.map((n) => n.id).join('+') : 'think:' + s.thinking.text).join(' > ') === 'think:先读 > a > think:再改 > note:k1 > b', '后一条消息的说明排在它自己的工具之前、更早的工具之后，同位置推理在说明之前', narrated)
  const legacy = segmentSteps(seg('n1', { commentary: [text('k2', '旧记录')], tools: [tool('a', 'bash')] }))
  ok(legacy.map((s) => s.kind === 'tools' ? s.tools.map((c) => c.id).join('+') : s.kind === 'notes' ? 'note:' + s.notes.map((n) => n.id).join('+') : 'think:' + s.thinking.text).join(' > ') === 'note:k2 > a', '没有位置的说明按旧行为排在最前', legacy)
  const plain = splitTurnProcess([seg('p0', { thinking: '只是想想', response: text('r1', '回答') })])
  ok(plain.process.length === 0, '没有工具与旁白时不因推理生成过程行', plain.process)
}

group('运行中默认展开：只留最近几段，其余收进「另外 N 项」')
{
  const many = Array.from({ length: 6 }, (_, i) => seg('s' + i, { commentary: [text('c' + i, '步骤' + i)], tools: [tool('a' + i, 'bash'), tool('b' + i, 'read')] }))
  const picked = pickLiveSegments(many)
  ok(picked.shown.map((x) => x.id).join() === 's3,s4,s5', '默认只留最近 3 段', picked.shown.map((x) => x.id))
  ok(picked.hidden === 6, '隐藏数按被收起的工具数计', picked.hidden)
  const short = pickLiveSegments(many.slice(0, 3))
  ok(short.shown.length === 3 && short.hidden === 0, '不超过上限时不隐藏', short)
  const pinned = pickLiveSegments([
    seg('p0', { tools: [tool('x', 'bash', 'error')] }),
    seg('p1', { tools: [tool('y', 'bash', 'error', { cancelled: true })] }),
    seg('p2', { tools: [tool('z', 'bash', 'running')] }),
    ...many.slice(0, 3)
  ])
  ok(pinned.shown.map((x) => x.id).join() === 'p0,p2,s0,s1,s2', '失败与进行中的段即使较早也保留，已取消的不算', pinned.shown.map((x) => x.id))
  ok(pinned.hidden === 1, '被收起的只剩已取消的那段', pinned.hidden)
  const quiet = pickLiveSegments(Array.from({ length: 5 }, (_, i) => seg('n' + i, { commentary: [text('k' + i, '想法')] })))
  ok(quiet.shown.length === 3 && quiet.hidden === 2, '只有旁白的段按段数计', quiet)
}

group('每轮过程入口：摘要只数已有思考段与操作')
{
  const keep = splitTurnProcess([seg('k0', { thinking: '先想', response: text('r1', '回答', false) })], { keepThinking: true })
  ok(keep.process.length === 1 && keep.process[0].response === null && keep.reply?.response?.id === 'r1', '保留思考时，只有推理的回合也有过程入口，回复不进入口', keep.process)
  const plain = splitTurnProcess([seg('k1', { thinking: '先想', response: text('r1', '回答', false) })])
  ok(plain.process.length === 0, '默认仍不因推理单独生成过程行', plain.process)
  const turn = [
    seg('t0', { thinking: '读文件前', tools: [tool('a', 'read'), tool('b', 'bash', 'error')] }),
    { ...seg('t1', { commentary: [text('c1', '再看看')], tools: [tool('c', 'todo_write'), tool('d', 'read', 'ok', { parentToolCallId: 'a' })] }), thinkingParts: [{ text: '一', at: 0 }, { text: '二', at: 1 }] },
    seg('t2', { tools: [tool('e', 'grep')] })
  ]
  const summary = processSummary(turn)
  ok(summary.thinking === 3, '思考按段计数，同一段多次推理分开计', summary)
  ok(summary.actions === 3, '操作数不含待办调用；有子调用的脚本按内部调用计', summary)
  ok(summary.commands === 1 && summary.tools === 2, '摘要分成命令数与其余工具数', summary)
  ok(summary.failed === 1, '失败数来自已有工具状态', summary)
  const none = processSummary([seg('n0', { commentary: [text('c', '只有旁白')] })])
  ok(none.thinking === 0 && none.actions === 0 && none.failed === 0, '只有旁白时摘要为空，入口退回无标题的铺开', none)
}

group('过程行失败计数：只按回合最终状态决定是否标红')
{
  ok(processFailuresAlert({ terminalReason: 'completed' }, false) === false, '正常收尾：失败计数不标红')
  ok(processFailuresAlert({}, false) === false, '没有终止记录且没有错误：按正常收尾处理')
  ok(processFailuresAlert({ terminalReason: 'completed', error: '临时错误', errorRecovered: true }, false) === false, '中途报错后恢复并正常收尾：不标红')
  ok(processFailuresAlert({ terminalReason: 'failed' }, false) === true, '以失败结束：标红')
  ok(processFailuresAlert({ terminalReason: 'stopped' }, false) === true, '被中止：标红')
  ok(processFailuresAlert({ terminalReason: 'interrupted' }, false) === true, '被中断：标红')
  ok(processFailuresAlert({ error: '模型报错' }, false) === true, '以错误结束：标红')
  ok(processFailuresAlert({ terminalReason: 'completed' }, true) === true, '运行中保持现状：失败计数仍标红')
}

group('回合结束后进度叙述收进过程：最终答复始终露出')
{
  const segs = [
    seg('f0', { response: text('lead', '我先确认仓库地址。', false) }),
    seg('f1', { tools: [tool('t1', 'bash')], response: text('n1', '备份已保存。正在核对提交。', false) }),
    seg('f2', { tools: [tool('t2', 'bash')], response: text('n2', '远端已更新。还有一处残留。', false) }),
    seg('f3', { tools: [tool('t3', 'read')], response: text('final', '已从远端撤下。', false) })
  ]
  const live = splitTurnProcess(segs)
  ok(live.earlierReplies.map((s) => s.id).join() === 'f1,f2', '运行中（不折叠）：工具之后的叙述照常露出', live.earlierReplies.map((s) => s.id))
  const folded = splitTurnProcess(segs, { foldReplies: true })
  ok(folded.earlierReplies.length === 0, '结束后：工具之后的叙述不再露出', folded.earlierReplies)
  ok(folded.leadReplies.length === 0, '第一次工具调用之前的计划说明也收进过程', folded.leadReplies.map((s) => s.id))
  ok(folded.reply?.response?.id === 'final', '最终答复始终露出', folded.reply?.response?.id)
  ok(folded.process.map((s) => s.id).join() === 'f0:narration,f1,f1:narration,f2,f2:narration,f3', '计划说明排在过程最前，叙述与工具按时间交错', folded.process.map((s) => s.id))
  ok(folded.process[2].commentary[0]?.id === 'n1' && folded.process[1].response === null, '叙述作为过程旁白，原段去掉回复', folded.process.slice(0, 3))
  const replyFirst = splitTurnProcess([seg('q0', { response: text('q-lead', '先回答。', false) }), seg('q1', { tools: [tool('qt', 'bash')] })], { foldReplies: true })
  ok(replyFirst.leadReplies.length === 0 && replyFirst.reply?.response?.id === 'q-lead', '答复先于工具时答复不被收起', replyFirst)
  const noTools = splitTurnProcess([seg('m0', { response: text('m-lead', '说明', false) }), seg('m1', { response: text('m-final', '结论', false) })], { foldReplies: true })
  ok(noTools.leadReplies.map((s) => s.id).join() === 'm0' && noTools.process.length === 0, '没有工具的回合：前面的正文照常露出', noTools)
  ok(processSummary(folded.process).actions === 3, '折叠不改变操作计数', processSummary(folded.process))
}

group('汇报摊开：过程按汇报切成「汇报 / 工具组」交替')
{
  const shape = (items) => items.map((item) => item.kind === 'notes'
    ? 'n(' + item.notes.map((note) => note.id).join('+') + ')'
    : 'g(' + item.segments.map((segment) => [segment.thinking ? 'T' : '', ...segment.tools.map((call) => call.id)].filter(Boolean).join('+')).join('|') + ')').join(' ')
  const process = [
    seg('a', { commentary: [text('n1', '先读文档')], tools: [tool('r1', 'read'), tool('r2', 'read')] }),
    seg('b', { tools: [tool('g1', 'grep')] }),
    seg('c', { thinking: '想清楚了', commentary: [text('n2', '两处要改')], tools: [tool('e1', 'edit')] }),
    seg('d', { tools: [tool('b1', 'bash')] })
  ]
  const items = spreadProcess(process)
  ok(shape(items) === 'n(n1) g(r1+r2|g1|T) n(n2) g(e1|b1)', '汇报之间的全部步骤归成一组，汇报前的思考留在前一组', shape(items))
  ok(items[1].segments[1] === process[1], '没有汇报的段原样进组，不复制')
  ok(items[1].key === 'group:a~1' && items[3].key === 'group:c~1', '组的键取首段，后续追加步骤不变', items.map((item) => item.key))
  ok(spreadProcess(process)[1].segments[0] === items[1].segments[0], '同一段重复切分拿到同一份结果')
  const mid = spreadProcess([{ ...seg('m', { commentary: [{ ...text('k', '改到一半'), at: 1 }], tools: [tool('x', 'bash'), tool('y', 'bash')] }), thinking: '甲\n\n乙', thinkingParts: [{ text: '甲', at: 0, ms: 400 }, { text: '乙', at: 2, ms: 600 }] }])
  ok(shape(mid) === 'g(T+x) n(k) g(T+y)', '段内的汇报按工具位置把这一段切开', shape(mid))
  ok(mid[0].segments[0].thinkingMs === 400 && mid[2].segments[0].thinkingParts[0].at === 1, '切开后思考用时与位置跟着各自那一半', [mid[0].segments[0].thinkingMs, mid[2].segments[0].thinkingParts])
  const lead = [seg('t', { thinking: '先想', commentary: [text('n0', '开始')], tools: [tool('z', 'read')] })]
  ok(shape(spreadProcess(lead)) === 'g(T) n(n0) g(z)', '运行中：开头的思考单独成组', shape(spreadProcess(lead)))
  ok(shape(spreadProcess(lead, { foldThinking: true })) === 'n(n0) g(T|z)', '结束后：开头只有思考的组并进后面的工具组', shape(spreadProcess(lead, { foldThinking: true })))
  const onlyThought = [seg('o', { thinking: '只想了想' })]
  ok(shape(spreadProcess(onlyThought, { foldThinking: true })) === 'g(T)', '整轮只有思考时仍留一组', shape(spreadProcess(onlyThought, { foldThinking: true })))
  ok(shape(spreadProcess([seg('q', { commentary: [text('only', '只有汇报')] })])) === 'n(only)', '只有汇报的段不产生空组')
  ok(spreadEndsInGroup(process) === true && spreadEndsInGroup([seg('e', { commentary: [{ ...text('tail', '收尾说明'), at: 1 }], tools: [tool('w', 'bash')] })]) === false, '末尾是工具组还是汇报可以分辨')
}

group('中间阶段成果卡片就地留在对应过程组，重做时不挂到最下方')
{
  const art = (id, filename) => ({ id, filename, path: `C:/tmp/${filename}`, bytes: 1024, kind: 'html', previewable: true })
  const a1 = art('a1', 'preview.html')
  const a2 = art('a2', 'preview2.html')
  const redo = [
    seg('s1', { tools: [tool('t1', 'bash')], artifacts: [a1] }),
    seg('s2', { commentary: [text('n2', '重做一版更有质感的')], tools: [tool('t2', 'bash', 'running')] })
  ]
  const inlineRedo = inlineProcessArtifactIds(redo)
  ok(inlineRedo.has('a1'), '后面开始重做时，第一版成果归入前一组就地展示', [...inlineRedo])

  const finished = [
    seg('s1', { tools: [tool('t1', 'bash')], artifacts: [a1] }),
    seg('s2', { commentary: [text('n2', '重做一版更有质感的')], tools: [tool('t2', 'bash')], artifacts: [a2] })
  ]
  const inlineFinished = inlineProcessArtifactIds(finished)
  ok(inlineFinished.has('a1') && !inlineFinished.has('a2'), '两版都完成时，第一版留在原过程组，最新版留在底部', [...inlineFinished])

  const single = [seg('s1', { tools: [tool('t1', 'bash')], artifacts: [a1] })]
  ok(inlineProcessArtifactIds(single).size === 0, '单次产出且无后续步骤时，成果留在回复底部')
  ok(inlineProcessArtifactIds(single, { hasTail: true }).has('a1'), '后面有尾部段时，前段成果归入原过程组')
  ok(processGroupArtifacts([seg('x', { artifacts: [a1, a1, a2] })]).map((item) => item.id).join(',') === 'a1,a2', '同组内按 id 去重')
}

group('过程摘要：按工具类型归类并带改动行数')
{
  ok(JSON.stringify(lineDelta('a\nb\nc', 'a\nB\nc')) === JSON.stringify({ added: 1, removed: 1 }), '行增删按公共首尾裁掉后计算', lineDelta('a\nb\nc', 'a\nB\nc'))
  ok(JSON.stringify(estimateCallLines({ args: { path: 'a', edits: [{ oldText: 'x', newText: 'y\nz' }] } })) === JSON.stringify({ added: 2, removed: 1 }), '没有快照时用 edit 参数估算行数')
  ok(JSON.stringify(estimateCallLines({ args: {}, details: { fileDiff: { path: 'a', added: 4, removed: 2, status: 'modified', patch: '', before: {}, after: {} } } })) === JSON.stringify({ added: 4, removed: 2 }), '有快照时以快照为准')
  const mixed = processSummary([seg('p0', { tools: [
    tool('b1', 'bash', 'ok', { args: { command: 'ls' } }),
    tool('b2', 'bash', 'ok', { args: { command: 'pwd' } }),
    tool('c1', 'codemode', 'ok', { args: { code: 'x' } }),
    tool('r1', 'read', 'ok', { args: { path: 'a.md' } }),
    tool('r2', 'read', 'ok', { args: { path: 'a.md' } }),
    tool('r3', 'read', 'ok', { args: { path: 'b.md' } }),
    tool('e1', 'edit', 'ok', { args: { path: '.local-docs/STATUS.md', edits: [{ oldText: 'old', newText: 'new' }] } }),
    tool('w1', 'write', 'ok', { args: { path: 'new.md', content: 'a\nb' } }),
    tool('w2', 'edit', 'ok', { args: { path: 'new.md', edits: [{ oldText: 'a', newText: 'A' }] } }),
    tool('x1', 'edit', 'error', { args: { path: 'bad.md', edits: [{ oldText: 'a', newText: 'b' }] } }),
    tool('q1', 'AskUserQuestion', 'ok', { args: { questions: [] } }),
    tool('g1', 'grep', 'ok', { args: { pattern: 'x' } })
  ] })])
  ok(mixed.commands === 2 && mixed.code === 1, '命令与 codemode 分开计', mixed)
  ok(mixed.reads === 2, '读取按不同文件计', mixed.reads)
  ok(mixed.edits.length === 1 && mixed.edits[0].base === 'STATUS.md' && mixed.edits[0].added === 1 && mixed.edits[0].removed === 1, '编辑记文件名与行数，失败的编辑不算', mixed.edits)
  ok(mixed.creates.length === 1 && mixed.creates[0].added === 3 && mixed.creates[0].removed === 1, '新建后再编辑仍算新建，行数累加', mixed.creates)
  ok(mixed.searches === 1 && mixed.other === 0, '提问不算其他操作，grep 记为搜索', mixed)
  ok(mixed.tools === 8, '其余工具数按调用计，提问不算', mixed.tools)
  const twoAgents = processSummary([seg('ag', { tools: [
    tool('ag1', 'bash', 'ok', { args: { command: 'yan subagent start --task a && yan subagent start --task b' } }),
    tool('ag2', 'bash', 'ok', { args: { command: 'yan subagent start --task c' } }),
    tool('qq', 'question', 'running', { args: { question: 'x' } })
  ] })])
  ok(twoAgents.agents === 3 && twoAgents.questions === 1 && twoAgents.other === 0, '一条命令派出多个子 Agent 按个数计，进行中的提问单独归类', twoAgents)
  const nested = processSummary([seg('cm', { tools: [
    tool('cm1', 'codemode', 'ok', { args: { code: 'x' } }),
    tool('cm1a', 'bash', 'ok', { parentToolCallId: 'cm1', args: { command: 'ls' } }),
    tool('cm1b', 'bash', 'error', { parentToolCallId: 'cm1', args: { command: 'pwd' } }),
    tool('cm1c', 'read', 'ok', { parentToolCallId: 'cm1', args: { path: 'a.md' } }),
    tool('b9', 'bash', 'ok', { args: { command: 'git status' } })
  ] })])
  ok(nested.commands === 3 && nested.code === 0 && nested.tools === 1, '外层计数等于内层之和：脚本按内部调用计，不把脚本本身算成命令', nested)
  ok(nested.failed === 1, '内部调用的失败计入外层', nested.failed)
  const web = processSummary([seg('w0', { tools: [tool('ws', 'web_search', 'ok', { args: { query: 'float rounding' } })] })])
  ok(web.web === 1 && web.other === 0, '单独一次联网搜索记为联网搜索，不算其他操作', web)
  const fetched = processSummary([seg('w1', { tools: [tool('wf', 'web_fetch', 'ok', { args: { url: 'https://example.com' } }), tool('ls', 'ls', 'ok', { args: { path: '.' } }), tool('mc1', 'mcp__codegraph__search', 'ok'), tool('mc2', 'mcp__codegraph__read', 'ok'), tool('mc3', 'mcp__github__issues', 'ok'), tool('oth', 'custom_tool', 'ok')] })])
  ok(fetched.fetches === 1 && fetched.lists === 1 && fetched.other === 1, '网页抓取、列目录与其他工具各自计数', fetched)
  ok(JSON.stringify(fetched.mcpServers) === JSON.stringify(['codegraph', 'github']), 'MCP 按服务名去重保序提取，不再混入通用工具计数', fetched.mcpServers)
}

group('运行中阶段短句、折叠可查找文本与落稳缓冲')
{
  const liveThought = [seg('lt', { thinking: '**分析旧架构**\n细看细节\n\n**梳理消息流差异**\n对比项', thinkingLive: true })]
  ok(liveProcessCaption(liveThought, '检查现有组件') === '梳理消息流差异', '实时思考含加粗标题时优先取最新标题', liveProcessCaption(liveThought, '检查现有组件'))
  const plainSeg = [seg('ps', { tools: [tool('t1', 'bash', 'running')] })]
  ok(liveProcessCaption(plainSeg, '查看参考软件的界面结构') === '查看参考软件的界面结构', '无实时思考标题时采用当前进行中的任务条', liveProcessCaption(plainSeg, '查看参考软件的界面结构'))
  ok(liveProcessCaption(plainSeg, null) === null, '既无实时思考标题也无进行中任务时回退状态文案')

  const findable = buildProcessFindableText([
    seg('f1', {
      commentary: [text('n1', '先核对折叠屏截图警告')],
      thinking: 'The prompt says biometric auth is needed',
      tools: [
        tool('t1', 'bash', 'ok', { args: { command: 'adb shell screencap -p' } }),
        tool('t2', 'read', 'error', { args: { path: 'src/TurnProcess.tsx' }, output: 'ENOENT: missing file' })
      ]
    })
  ])
  ok(findable.includes('先核对折叠屏截图警告') && findable.includes('biometric auth') && findable.includes('adb shell screencap -p') && findable.includes('src/TurnProcess.tsx') && findable.includes('ENOENT'), '折叠可查找文本汇总旁白、思考、工具命令/路径与错误输出', findable)
  ok(buildProcessFindableText([seg('cap', { thinking: 'A'.repeat(200) })], 40).length <= 40, '可查找文本遵循字符上限')

  const actRead = { kind: 'tool', group: 'read', vars: { file: 'a.ts' } }
  const actBash = { kind: 'tool', group: 'command', vars: { command: 'ls' } }
  const s1 = settleHeldActivity(null, actRead, 1000)
  ok(s1.state.value === actRead && s1.wakeAt === null, '首次活跃立即生效')
  // 已经运行 3000ms 后请求落稳，仍应从请求落稳起额外守住 650ms（fallHoldMs）
  const s2 = settleHeldActivity(s1.state, null, 4000)
  ok(s2.state.value === actRead && s2.wakeAt === 4650, '长工具结束瞬间进入 650ms 落稳缓冲，防止连发工具间隙闪跳', s2)
  // 缓冲期内新工具到来，立刻切换且重置落稳计时
  const s3 = settleHeldActivity(s2.state, actBash, 4200)
  ok(s3.state.value === actBash && s3.state.restSince === null, '落稳缓冲内新工具到来立即切换', s3)
  // 缓冲期满后正式落稳
  const s4 = settleHeldActivity(s2.state, null, 4650)
  ok(s4.state.value === null && s4.wakeAt === null, '落稳期满后清回空闲态', s4)
}

group('插话与排队：同一次运行内的分段')
{
  const { turnRunPlace, runMessagesFrom, turnSpanMs } = mod
  const steered = [
    { id: 'u1', role: 'user', text: '写工具', timestamp: 1000 },
    { id: 'a1', role: 'assistant', text: '', timestamp: 2000, toolCalls: [{ id: 't1', name: 'write', status: 'ok', startedAt: 9000, endedAt: 40000 }] },
    { id: 'u2', role: 'user', text: '顺便写 README', timestamp: 30000 },
    { id: 'a2', role: 'assistant', text: '写好了', timestamp: 41000, generationTiming: { durationMs: 6000 }, turnTiming: { logicalTurnId: 'u2', startedAt: 1000, endedAt: 47000, elapsedMs: 46000, terminalReason: 'completed' } },
    { id: 'u3', role: 'user', text: '下一件事', timestamp: 60000 },
    { id: 'a3', role: 'assistant', text: '好', timestamp: 61000 }
  ]
  const head = turnRunPlace(steered, ['a1'])
  ok(head.continues === true && head.startedAt === null, '插话前的段：运行未结束，不算回合结束', head)
  const tail = turnRunPlace(steered, ['a2'])
  ok(tail.continues === false && tail.startedAt === 40000 && tail.runFirstId === 'a1', '插话后的段：从上一批工具结束起算，运行从 a1 开始', tail)
  ok(JSON.stringify(runMessagesFrom(steered, tail.runFirstId, ['a2']).map((m) => m.id)) === '["a1","a2"]', '整次运行的助手消息合并给改动卡', runMessagesFrom(steered, tail.runFirstId, ['a2']))
  const next = turnRunPlace(steered, ['a3'])
  ok(next.continues === false && next.startedAt === null && next.runFirstId === null, '运行结束后新发的消息是新的一次运行', next)
  ok(turnSpanMs(steered, ['a3'], []) === 1000, '新运行仍从用户消息起算', turnSpanMs(steered, ['a3'], []))
  const queued = [
    { id: 'u1', role: 'user', text: '问题', timestamp: 1000 },
    { id: 'a1', role: 'assistant', text: '答复', timestamp: 2000, generationTiming: { durationMs: 46000 } },
    { id: 'u2', role: 'user', text: '做完告诉我总数', timestamp: 20000 },
    { id: 'a2', role: 'assistant', text: '19 个', timestamp: 48500, generationTiming: { durationMs: 6500 } }
  ]
  const queuedPlace = turnRunPlace(queued, ['a2'])
  ok(queuedPlace.startedAt === 48000 && queuedPlace.runFirstId === 'a1', '运行内送达的排队消息沿用同一运行边界', queuedPlace)
  const notice = [
    { id: 'u1', role: 'user', text: '派子代理', timestamp: 1000 },
    { id: 'a1', role: 'assistant', text: '已派', timestamp: 2000, toolCalls: [{ id: 't', name: 'agent', status: 'ok', endedAt: 9000 }] },
    { id: 'n1', role: 'user', text: '<subagent-notification id="s1" status="done">\nx\n这是宿主自动发出的通知，不是用户的新消息：请据此继续原任务或汇总结果，不要复述本通知。', timestamp: 5000 },
    { id: 'a2', role: 'assistant', text: '汇总', timestamp: 9500 }
  ]
  ok(turnRunPlace(notice, ['a1']).continues === false, '子代理回传续跑保持现状，不当作插话', turnRunPlace(notice, ['a1']))
  const { joinedRunSettled } = mod
  ok(joinedRunSettled(steered, ['a1']) === true, '插话前的段：整段运行已带结束计时，算已结束')
  ok(joinedRunSettled(steered.slice(0, 4).map((m) => m.id === 'a2' ? { ...m, turnTiming: undefined } : m), ['a1']) === false, '插话后的段还在跑：前段不算结束')
  ok(joinedRunSettled(steered.slice(0, 3), ['a1']) === false, '插话后还没有回复：前段不算结束')
}

process.stdout.write(`\n结果：${reportCounts.pass} 通过，${reportCounts.fail} 失败\n`)
if (reportCounts.fail > 0 || reportCounts.pass === 0) process.exitCode = 1

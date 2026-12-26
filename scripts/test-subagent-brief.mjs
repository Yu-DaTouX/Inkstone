import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  runSubagentBriefTests(ok, await compile('src/shared/subagent-brief.ts', { platform: 'neutral' }))
})

export function runSubagentBriefTests(ok, mod) {
  const {
    parseSubagentBrief,
    briefPrompt,
    SUBAGENT_BRIEF_LIMITS,
    summarizeSubagentRun,
    SUBAGENT_SUMMARY_MAX
  } = mod

  {
    const minimal = parseSubagentBrief(undefined, '查一下这两个模块')
    ok(minimal.ok && minimal.brief.goal === '查一下这两个模块', '只给任务描述时，目标就用它')
    ok(minimal.brief.deliverables.length === 0 && minimal.brief.sources.length === 0 && minimal.brief.boundary === '', '没给的就是没有（不替调用方编）')

    const full = parseSubagentBrief(
      {
        goal: '摸清两个模块的错误处理是否一致',
        deliverables: ['一段结论', '不一致的具体位置', '一段结论'],
        sources: ['src/main/agent.ts', 'src/main/index.ts'],
        boundary: '只读，不要改代码'
      },
      'fallback'
    )
    ok(full.ok && full.brief.goal === '摸清两个模块的错误处理是否一致', '显式 goal 优先于任务描述')
    ok(full.brief.deliverables.length === 2, '交付物去重')
    ok(full.brief.sources.length === 2 && full.brief.boundary === '只读，不要改代码', '来源与边界原样保留')

    const noGoal = parseSubagentBrief({ goal: '   ' }, '   ')
    ok(!noGoal.ok, '既没有 goal 也没有任务描述：拒掉')
    const badList = parseSubagentBrief({ deliverables: '一段结论' }, 'x')
    ok(!badList.ok && /数组/.test(badList.error), 'deliverables 不是数组：给出可读错误', badList.error)
    const tooMany = parseSubagentBrief(
      { deliverables: Array.from({ length: SUBAGENT_BRIEF_LIMITS.maxDeliverables + 1 }, (_, i) => `第${i}项`) },
      'x'
    )
    ok(!tooMany.ok && /最多/.test(tooMany.error), '超过条数上限：如实报错，不静默截断')
    const longText = '长任务说明。'.repeat(40_000)
    const longGoal = parseSubagentBrief({ goal: longText }, 'x')
    ok(longGoal.ok && longGoal.brief.goal === longText, '很长的目标原样保留，不设长度上限')
    const longTask = parseSubagentBrief(undefined, longText)
    ok(longTask.ok && longTask.brief.goal === longText, '没有 brief 时很长的任务文本整段当目标')
    ok(!('maxGoal' in SUBAGENT_BRIEF_LIMITS) && SUBAGENT_BRIEF_LIMITS.maxBoundary === 2000 && SUBAGENT_BRIEF_LIMITS.maxItem === 500 && SUBAGENT_BRIEF_LIMITS.maxTitle === 40, '只取消目标上限，标题、边界、条目上限不变')
    ok(!parseSubagentBrief({ boundary: 'x'.repeat(SUBAGENT_BRIEF_LIMITS.maxBoundary + 1) }, 'x').ok, '边界说明超长仍然拒掉')

    const prompt = briefPrompt(full.brief, '查一下这两个模块的错误处理')
    ok(prompt.startsWith('摸清两个模块的错误处理是否一致'), 'prompt 从目标开始')
    ok(/要交回的东西：/.test(prompt) && /- 一段结论/.test(prompt), 'prompt 列出交付物')
    ok(/只依据这些来源（不要自行扩大）：/.test(prompt) && /src\/main\/agent\.ts/.test(prompt), 'prompt 写明只准依据的来源')
    ok(/边界：只读，不要改代码/.test(prompt), 'prompt 写出边界')
    ok(!/先说结论|简要汇报/.test(prompt), '任务外壳不再重复通用汇报要求（系统提示里保留一次）')

    const sameGoal = briefPrompt(minimal.brief, '查一下这两个模块')
    ok(!/任务原话/.test(sameGoal), '目标与任务描述相同时不重复写一遍')
    const english = parseSubagentBrief(
      {
        goal: 'Audit error handling across two modules',
        deliverables: ['Summary', 'Mismatches with file:line'],
        sources: ['src/main/agent.ts'],
        boundary: 'Read-only, do not edit files'
      },
      'Compare error handling'
    )
    ok(english.ok, '纯英文 brief 正常解析')
    const enPrompt = briefPrompt(english.brief, 'Compare error handling')
    ok(/Original task: Compare error handling/.test(enPrompt) && /Deliverables:/.test(enPrompt) && /Use only these sources/.test(enPrompt) && /Boundary: Read-only/.test(enPrompt) && !/任务原话|要交回的东西|只依据这些来源|边界：/.test(enPrompt), '英文任务使用英文标签骨架，不掺入中文模板拉偏语言', enPrompt)
    const enWithZhPath = parseSubagentBrief(
      { goal: 'Inspect the config loader', sources: ['docs/中文说明.md'], deliverables: ['Report'] },
      'Inspect the config loader'
    )
    ok(enWithZhPath.ok && /Deliverables:/.test(briefPrompt(enWithZhPath.brief, 'Inspect the config loader')) && !/要交回的东西/.test(briefPrompt(enWithZhPath.brief, 'Inspect the config loader')), '英文任务引用中文路径时不误判为中文任务')
    const jaTask = parseSubagentBrief(
      { goal: 'この設定ファイルの処理を確認して報告してください', deliverables: ['原因と修正案'] },
      '確認してください'
    )
    ok(jaTask.ok && /Deliverables:/.test(briefPrompt(jaTask.brief, '確認してください')) && !/要交回的东西/.test(briefPrompt(jaTask.brief, '確認してください')), '含汉字的日文任务不误判为中文标签骨架')
    const legacyBudget = parseSubagentBrief({ maxToolCalls: 1000 }, '模型自主决定调用次数')
    ok(legacyBudget.ok && !('maxToolCalls' in legacyBudget.brief), '旧调用预算字段不再保留（当作未知字段忽略）')
    ok(!/预算|最多.*次工具调用/.test(briefPrompt({ ...minimal.brief, maxToolCalls: 5 }, 'x')), '旧历史brief也不会生成调用预算指令')
    const explicitDeadline = parseSubagentBrief({ timeoutMinutes: 10 }, '有明确截止时间')
    ok(explicitDeadline.ok && explicitDeadline.brief.timeoutMinutes === 10, '显式总期限仍可选择')
    ok(/时间预算：约 10 分钟/.test(briefPrompt(explicitDeadline.brief, 'x')), '设了总期限时任务书写明时间预算')
    ok(!/时间预算|Time budget/.test(briefPrompt(minimal.brief, 'x')), '没设总期限时不写时间预算')
    const enDeadline = parseSubagentBrief({ goal: 'Audit the config loader', timeoutMinutes: 15 }, 'Audit the config loader')
    ok(enDeadline.ok && /Time budget: about 15 minutes/.test(briefPrompt(enDeadline.brief, 'Audit the config loader')), '英文任务用英文写时间预算')
  }

  {
    const transcript = [
      { role: 'user', text: '开始吧' },
      {
        role: 'assistant',
        text: '我先看看两边的读法。',
        toolCalls: [
          { name: 'read', args: { path: 'src/main/agent.ts' } },
          { name: 'grep', args: { pattern: 'catch (', path: 'src/main/index.ts' } },
          { name: 'bash', args: { command: 'ls -la' } },
          { name: 'write', args: { path: 'src/main/not-source.ts' } }
        ]
      },
      { role: 'assistant', text: '  两个模块的读法不一致：一个吞掉错误，一个往上抛。  ' }
    ]
    const result = summarizeSubagentRun(
      { transcript, diffPaths: ['src/main/index.ts', 'src/main/index.ts', 'src/main/agent.ts'], resultPath: '/tmp/sub.json', status: 'done' },
      1234
    )
    ok(result.summary === '两个模块的读法不一致：一个吞掉错误，一个往上抛。', '摘要取最后一条助手消息（并去掉首尾空白）')
    ok(result.summaryFrom === 'last-message' && !result.summaryTruncated, '摘要来源如实标注（最后一段话）')
    ok(result.fullText === result.summary, '没有超长时全文与短摘要一致')
    ok(result.sources.join(',') === 'src/main/agent.ts,src/main/index.ts', '来源只取读类工具的位置参数（bash / write / 搜索词不算）', result.sources.join(','))
    ok(result.artifacts.join(',') === 'src/main/index.ts,src/main/agent.ts,src/main/not-source.ts,/tmp/sub.json', '成果：改动文件去重 + 成功写入的文件 + 结果文件', result.artifacts.join(','))
    ok(result.openQuestions.length === 0, '未决问题**不猜**（恒为空，留给主 agent 判断）')
    ok(result.at === 1234, '时间由调用方给（便于稳定推送）')
    ok(result.summary.length > 0 && result.artifacts.length === 4, '摘要与成果都有内容')

    const errOnly = summarizeSubagentRun({ transcript: [{ role: 'user', text: 'hi' }], error: 'pi 子进程提前退出', status: 'error' }, 5)
    ok(errOnly.summaryFrom === 'error' && /提前退出/.test(errOnly.summary), '没有助手正文时用错误文本并标注来源')
    ok(errOnly.summary.length > 0, '错误文本也算有内容（要让主 agent 看到）')

    const empty = summarizeSubagentRun({ transcript: [], status: 'starting' }, 5)
    ok(empty.summary === '' && empty.summaryFrom === 'none' && empty.sources.length === 0 && empty.artifacts.length === 0, '什么都没有时如实给空')

    const long = summarizeSubagentRun(
      { transcript: [{ role: 'assistant', text: 'a'.repeat(SUBAGENT_SUMMARY_MAX + 50) }], status: 'done' },
      5
    )
    ok(long.summaryTruncated && [...long.summary].length === SUBAGENT_SUMMARY_MAX + 1, '超长摘要截断并带省略号（界面用）')
    ok(long.summary.endsWith('…'), '截断用省略号标明')
    ok(long.fullText.length === SUBAGENT_SUMMARY_MAX + 50 && !long.fullText.endsWith('…'), '全文另存一份，不受界面短摘要截断影响')

    const readOnly = summarizeSubagentRun(
      {
        transcript: [
          {
            role: 'assistant',
            text: '看完了。',
            toolCalls: [
              { name: 'fetch', args: { url: 'https://example.com/a' } },
              { name: 'web_fetch', args: { url: 'https://example.com/b' } },
              { name: 'web_fetch', args: { url: 'https://example.com/b', action: 'find' } },
              { name: 'grep', args: { pattern: 'TODO' } }
            ]
          }
        ],
        status: 'done'
      },
      7
    )
    ok(
      readOnly.artifacts.length === 0 && readOnly.sources.join(',') === 'https://example.com/a,https://example.com/b',
      '只读任务：成果为空、来源仍取位置（搜索词不算）',
      readOnly.sources.join(',')
    )
  }
}

import './lib/test-isolate.mjs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ProjectMemory } = await compile('src/main/memory/project-memory.ts')
  const { MemoryOrganizer, buildOrganizeCorpus, checkQuotaEligible, cleanUtteranceForOrganize } = await compile('src/main/memory/memory-organizer.ts')
  const { createDataBackup, readDataBackup, verifyDataBackup } = await compile('src/main/data-backup.ts')

  const base = await mkdtemp(join(tmpdir(), 'memory-org-'))
  const sessions = join(base, 'sessions')
  const yan = join(base, 'yan')
  const root = join(yan, 'memory')
  const backupOut = join(base, 'backup-out')
  await mkdir(sessions, { recursive: true })
  await mkdir(root, { recursive: true })
  await mkdir(backupOut, { recursive: true })

  let now = Date.parse('2026-12-20T10:00:00.000Z')
  const day = (iso) => Date.parse(iso)
  const writeSess = (id, rows) =>
    writeFile(
      join(sessions, `${id}.jsonl`),
      [JSON.stringify({ type: 'session', id, cwd: 'C:/repo' }), ...rows.map((r) => JSON.stringify(r))].join('\n') + '\n'
    )

  try {
    for (const [i, raw] of ['\0'.repeat(128), '', '{"candidates":[', '[]', '{"version":1,"candidates":false,"dismissed":[]}'].entries()) {
      const dir = join(base, 'corrupt-' + i)
      await mkdir(dir)
      const file = join(dir, 'candidates.json')
      await writeFile(file, raw)
      const store = new ProjectMemory({ root: dir, sessions, readonly: false }).candidates
      await store.status()
      ok((await readdir(dir)).length === 1, '只读取状态不产生备份')
      await store.recordRun({ attempted: true })
      const copies = (await readdir(dir)).filter(name => name.startsWith('candidates.json.corrupt-'))
      ok(copies.length === 1 && await readFile(join(dir, copies[0]), 'utf8') === raw, '重建候选记忆前保留完整原件 ' + i)
    }
    const blocked = join(base, 'blocked')
    await mkdir(join(blocked, 'candidates.json'), { recursive: true })
    const store = new ProjectMemory({ root: blocked, sessions, readonly: false }).candidates
    ok(await store.recordRun({ attempted: true }).then(() => false, () => true), '读取故障不能当成空候选表写回')

    // 1. 语料清洗：去代码块、丢弃 >1500 字长粘贴
    ok(cleanUtteranceForOrganize('请先给方案\n```ts\nconst a = 1\n```\n再改代码') === '请先给方案 再改代码', '语料清洗自动剥离 fenced code block')
    ok(cleanUtteranceForOrganize('长'.repeat(1600)) === null, '超过 1500 字的长粘贴被跳过')

    // 准备 3 个不同会话、跨 2 天的真实用户原话
    await writeSess('s1', [
      { type: 'message', id: 'm1', parentId: null, timestamp: '2026-12-18T02:00:00.000Z', message: { role: 'user', content: '先别改，把方案发我看看' } }
    ])
    await writeSess('s2', [
      { type: 'message', id: 'm2', parentId: null, timestamp: '2026-12-18T06:00:00.000Z', message: { role: 'user', content: '改代码前先出方案让我确认' } }
    ])
    await writeSess('s3', [
      { type: 'message', id: 'm3', parentId: null, timestamp: '2026-12-20T04:00:00.000Z', message: { role: 'user', content: '老规矩，先出方案再动代码' } }
    ])

    const utterances = [
      { path: join(sessions, 's1.jsonl'), entryId: 'm1', at: day('2026-12-18T02:00:00.000Z'), text: '先别改，把方案发我看看' },
      { path: join(sessions, 's2.jsonl'), entryId: 'm2', at: day('2026-12-18T06:00:00.000Z'), text: '改代码前先出方案让我确认' },
      { path: join(sessions, 's3.jsonl'), entryId: 'm3', at: day('2026-12-20T04:00:00.000Z'), text: '老规矩，先出方案再动代码' }
    ]
    const summaries = ['s1', 's2', 's3'].map((id) => ({ id, path: join(sessions, `${id}.jsonl`), cwd: 'C:/repo', projectId: 'P1', title: id, updatedAt: now }))

    // 验证滑动窗口：即使上次在 12-19 跑过（当时只有 s1/s2 不足 3 会话），今天加了 s3 依然能凑齐 3 会话跨 2 天
    const corpus = buildOrganizeCorpus(
      utterances,
      summaries.map((s) => ({ sessionId: s.id, path: s.path, relFile: `${s.id}.jsonl`, cwd: s.cwd, projectId: s.projectId })),
      day('2026-12-19T00:00:00.000Z')
    )
    ok(corpus.hasNewSinceLastRun === true && corpus.sessionCount === 3, '滑动窗口检测到新增会话并完整纳入近 30 天跨天会话')

    // 最近一个会话很长时，别的会话仍要有位置：建议至少要三个会话作依据
    const meta = (id) => ({ sessionId: id, path: `/${id}.jsonl`, relFile: `${id}.jsonl`, cwd: '/p' })
    const long = Array.from({ length: 300 }, (_, i) => ({ path: '/long.jsonl', entryId: `l${i}`, at: day('2026-12-20T00:00:00.000Z') + i, text: `第 ${i} 句：${'请把这一段逻辑解释清楚。'.repeat(10)}` }))
    const short = ['x', 'y', 'z'].map((id, i) => ({ path: `/${id}.jsonl`, entryId: `${id}1`, at: day('2026-12-19T00:00:00.000Z') - i, text: '改代码前先出方案让我确认' }))
    const crowded = buildOrganizeCorpus([...long].reverse().concat(short), ['long', 'x', 'y', 'z'].map(meta))
    ok(crowded.sessionCount === 4 && crowded.charCount <= 20_000, '一个很长的会话不会挤掉别的会话', JSON.stringify([crowded.sessionCount, crowded.charCount]))
    ok(crowded.prompt.includes('[l299|') && !crowded.prompt.includes('[l0|') && crowded.prompt.indexOf('[l298|') < crowded.prompt.indexOf('[l299|'), '长会话放不下时留最近的，仍按时间排')

    // 2. 额度校验口径
    ok(checkQuotaEligible({ provider: 'anthropic', supported: true, windows: [{ id: 'w', label: '5h', used: 85, total: 100 }] }).ok === false, '剩余额度低于 20% 跳过')
    ok(checkQuotaEligible({ provider: 'anthropic', supported: true, windows: [{ id: 'w', label: '5h', used: 50, total: 100 }] }).ok === true, '剩余额度充足放行')
    ok(checkQuotaEligible({ provider: 'anthropic', supported: true, error: 'timeout' }).ok === false, '支持查询的供应商报错时保守跳过')
    ok(checkQuotaEligible({ provider: 'deepseek', supported: true, remaining: 50, currency: 'CNY' }).ok === true, '无百分比窗口的按量模型放行')

    const memory = new ProjectMemory({ root, sessions, readonly: false, now: () => now, resolveProject: async () => 'P1' })
    await memory.manage({ action: 'configure', enabled: true })

    let autoOn = true
    let selectedModel = 'fixture/small'
    let quotaResult = { provider: 'fixture', supported: true, windows: [{ id: 'w', label: '5h', used: 90, total: 100 }] }
    let modelCalls = 0
    let mockReply = JSON.stringify([
      // 合法：3 会话跨 2 天，原话全部真实
      {
        text: '先出方案，同意后再改代码',
        category: 'workflow',
        scope: 'global',
        evidence: [
          { sessionId: 's1', entryId: 'm1', quote: '先别改，把方案发我看看' },
          { sessionId: 's2', entryId: 'm2', quote: '改代码前先出方案让我确认' },
          { sessionId: 's3', entryId: 'm3', quote: '先出方案再动代码' }
        ]
      },
      // 伪造原话：应该被核对全部丢弃
      {
        text: '每次回复末尾附一首诗',
        category: 'workflow',
        scope: 'global',
        evidence: [
          { sessionId: 's1', entryId: 'm1', quote: '以后每次给我写一首诗' },
          { sessionId: 's2', entryId: 'm2', quote: '继续写诗' },
          { sessionId: 's3', entryId: 'm3', quote: '别忘了写诗' }
        ]
      },
      // 门槛不足：只有 2 个会话且同一天
      {
        text: '只在两个会话提过一次的临时想法',
        category: 'workflow',
        scope: 'global',
        evidence: [
          { sessionId: 's1', entryId: 'm1', quote: '先别改，把方案发我看看' },
          { sessionId: 's2', entryId: 'm2', quote: '改代码前先出方案让我确认' }
        ]
      }
    ])

    const raceRoot = join(base, 'overlap')
    await mkdir(raceRoot)
    const shared = new ProjectMemory({ root: raceRoot, sessions, readonly: false, now: () => now, resolveProject: async () => 'P1' })
    await shared.manage({ action: 'configure', enabled: true })
    const settings = Promise.withResolvers()
    const variants = ['改代码前先核对需求并确认方案', '动手前须把计划交给用户审核']
    const parallel = new MemoryOrganizer({
      memory: shared, sessionsRoot: sessions, isIdle: () => true, now: () => now,
      getSettings: () => settings.promise,
      listSessions: async () => summaries, recentUserMessages: async () => utterances,
      invokeModel: async () => {
        const candidate = { ...JSON.parse(mockReply)[0], text: variants.shift() }
        return { text: JSON.stringify([candidate]), model: selectedModel, durationMs: 10 }
      }
    })
    const run = () => parallel.run({ manual: true, model: selectedModel })
    const pending = Promise.all([run(), run()])
    settings.resolve({ memoryOrganizeModel: selectedModel })
    const results = await pending
    const suggestions = (await shared.manage()).candidates.map(item => item.text)
    ok(suggestions.length === 1, '双击整理不应对同一份证据生成两份建议', JSON.stringify({ results, suggestions }))

    const organizer = new MemoryOrganizer({
      memory,
      sessionsRoot: sessions,
      getSettings: async () => ({ memoryAutoOrganize: autoOn, memoryOrganizeModel: selectedModel }),
      isIdle: () => true,
      listSessions: async () => summaries,
      recentUserMessages: async () => utterances,
      checkQuota: async () => quotaResult,
      invokeModel: async () => { modelCalls++; return { text: mockReply, model: selectedModel, durationMs: 10 } },
      now: () => now
    })

    // 模型调用失败也算当天一次，第二天仍能整理到这些消息
    const flakyRoot = join(base, 'flaky')
    await mkdir(flakyRoot)
    let flakyNow = now, flakyCalls = 0, broken = true
    const flakyMemory = new ProjectMemory({ root: flakyRoot, sessions, readonly: false, now: () => flakyNow, resolveProject: async () => 'P1' })
    const flaky = new MemoryOrganizer({
      memory: flakyMemory, sessionsRoot: sessions, isIdle: () => true, now: () => flakyNow,
      getSettings: async () => ({ memoryAutoOrganize: true, memoryOrganizeModel: selectedModel }),
      listSessions: async () => summaries, recentUserMessages: async () => utterances,
      invokeModel: async () => {
        flakyCalls++
        if (broken) throw new Error('model timeout')
        return { text: mockReply, model: selectedModel, durationMs: 10 }
      }
    })
    const outcomes = []
    for (let i = 0; i < 6; i++) { outcomes.push((await flaky.tickAuto()).skipped); flakyNow += 10 * 60_000 }
    const failedStatus = (await flakyMemory.manage()).organize
    ok(flakyCalls === 1 && outcomes[0] === 'error' && outcomes.slice(1).every((s) => s === 'daily_limit'), '自动整理失败后当天不再调用模型', outcomes.join())
    ok(failedStatus.lastError === 'model timeout' && failedStatus.lastRunAt === undefined, '失败原因照常显示，且不当成已整理过')
    flakyNow += 24 * 3600_000
    broken = false
    const recovered = await flaky.tickAuto()
    ok(recovered.ran && recovered.added === 1 && !(await flakyMemory.manage()).organize.lastError, '第二天重试成功，失败那天的消息没有漏掉', JSON.stringify(recovered))

    // 3. 低额度跳过
    const lowRes = await organizer.tickAuto()
    ok(lowRes.ran === false && lowRes.skipped === 'quota_low' && modelCalls === 0, '自动整理在额度低于 20% 时跳过且不调模型')

    // 4. 额度恢复后自动整理运行：核对原话、丢弃伪造、过门槛入待确认
    quotaResult = { provider: 'fixture', supported: true, windows: [{ id: 'w', label: '5h', used: 20, total: 100 }] }
    const okRes = await organizer.tickAuto()
    ok(okRes.ran === true && okRes.added === 1 && modelCalls === 1, '通过 3 会话跨 2 天门槛且真实原话匹配 1 条入待确认，伪造与不足门槛均被丢弃')

    // 5. 每日上限：同一天再次 tickAuto 不再运行
    const sameDay = await organizer.tickAuto()
    ok(sameDay.ran === false && sameDay.skipped === 'daily_limit' && modelCalls === 1, '同一天最多自动整理一次')

    const view1 = await memory.manage()
    ok(view1.pending === 1 && view1.candidates[0].text === '先出方案，同意后再改代码' && view1.candidates[0].evidence.length === 3, '待确认条目附带从原会话动态核对取出的 3 处原话')

    // 6. 忽略后不再出现
    await memory.manage({ action: 'candidate.dismiss', id: view1.candidates[0].id })
    ok((await memory.manage()).pending === 0, '忽略后立即从待确认消失')
    now += 2 * 24 * 3600 * 1000 // 两天后再跑一次
    const afterDismiss = await organizer.run({ manual: true, model: selectedModel })
    ok(afterDismiss.added === 0 && (await memory.manage()).pending === 0, '点过忽略的习惯再次整理也不会重新出现')
    const nextManual = await organizer.run({ manual: true, model: selectedModel })
    ok(nextManual.ran && (await memory.manage()).pending === 0, '上次已结束时仍允许同日手动整理，已忽略的建议不复活')

    // 7. 最多同时显示 5 条 + 30 天未处理自动过期
    const distinctTexts = [
      '修改界面后附上修改前后的对比截图',
      '提交说明一律使用中文并精简描述改动原因',
      '回复优先给出最终结论再展开细节',
      '遇到多种实现方案先列出利弊再让用户拍板',
      '运行全量耗时测试之前先征求用户同意',
      '不要在提交信息里自动附加协作签名',
      '发现既有无关失败只记录现象不顺手修改'
    ]
    mockReply = JSON.stringify(distinctTexts.map((text) => ({
      text,
      category: 'workflow',
      scope: 'global',
      evidence: [
        { sessionId: 's1', entryId: 'm1', quote: '先别改，把方案发我看看' },
        { sessionId: 's2', entryId: 'm2', quote: '改代码前先出方案让我确认' },
        { sessionId: 's3', entryId: 'm3', quote: '老规矩，先出方案再动代码' }
      ]
    })))
    await organizer.run({ manual: true, model: selectedModel })
    const capped = await memory.manage()
    ok(capped.candidates.length === 5 && capped.pending === 5, '待确认最多同时显示 5 条')

    // 8. 备份白名单：candidates.json 纳入完整备份与核心自动备份并校验通过
    const piAgent = join(base, 'pi-agent')
    await mkdir(piAgent, { recursive: true })
    await writeFile(join(yan, 'desktop.json'), JSON.stringify({ lang: 'zh-CN' }))
    const backup = await createDataBackup(backupOut, sessions, yan, { piAgent })
    const verified = await verifyDataBackup(backup.path)
    ok(verified.files >= 2, '完整备份包含记忆与待确认文件且校验通过')
    const coreBackup = await createDataBackup(backupOut, sessions, yan, { piAgent, coreOnly: true })
    const { manifest: coreManifest } = await readDataBackup(coreBackup.path)
    ok(coreManifest.files.some((f) => f.path === 'yan/memory/candidates.json'), 'candidates.json 已纳入备份名单并进入核心备份')

    // 只在某个项目里反复出现的做法，直接采纳后仍只属于那个项目
    const { projectKey } = await compile('src/main/memory/memory-profile.ts')
    const ref = { sessionId: 's1', file: 's1.jsonl', entryId: 'm1', at: now, digest: 'x' }
    const { added: [scoped] } = await memory.candidates.propose([{ text: '接口字段命名沿用后端下划线写法', category: 'workflow', scope: 'project', home: projectKey({ projectId: 'P1', cwd: 'C:/repo' }), sourceCwd: 'C:/repo', sourceProjectId: 'P1', reason: 'tainted_explicit', evidence: [ref] }], [])
    const scopedView = await memory.manage({ action: 'candidate.accept', id: scoped.id })
    ok(scopedView.items.find((i) => i.text.startsWith('接口字段'))?.scope === 'project', '采纳项目范围的候选不会变成全局')

    // 采纳失败时候选留在原处；连点两次只生效一次
    const { added: [kept] } = await memory.candidates.propose([{ text: '长表格默认冻结首行方便对照', category: 'workflow', scope: 'global', reason: 'tainted_explicit', evidence: [ref] }], [])
    let refused = ''
    await memory.manage({ action: 'candidate.accept', id: kept.id, text: 'password: dummy-test' }).catch((e) => { refused = String(e) })
    ok(/sensitive/.test(refused) && (await memory.manage()).candidates.some((c) => c.id === kept.id), '采纳时内容不合规会报错，候选仍在待确认里', refused)
    const twice = await Promise.allSettled([1, 2].map(() => memory.manage({ action: 'candidate.accept', id: kept.id })))
    const afterTwice = await memory.manage()
    ok(twice.map((r) => r.status).join() === 'fulfilled,rejected' && afterTwice.items.filter((i) => i.text.startsWith('长表格')).length === 1 && !afterTwice.candidates.some((c) => c.id === kept.id), '同时采纳两次只记一条，成功后候选才移除')

    // 9. 30 天过期自动消失
    now += 31 * 24 * 3600 * 1000
    const expired = await memory.manage()
    ok(expired.candidates.length === 0 && expired.pending === 0, '待确认 30 天未处理自动消失')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

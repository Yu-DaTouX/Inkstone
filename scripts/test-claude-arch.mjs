import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  // 1. 不可见停表节能时钟
  {
    const { createVisibilityClock } = await compile('src/renderer/src/features/session/run-clock.ts', { platform: 'neutral' })
    let now = 10_000
    let tickFn = null
    let cleared = 0
    let starts = 0
    const listeners = new Set()
    const doc = {
      visibilityState: 'visible',
      addEventListener(_type, fn) { listeners.add(fn) },
      removeEventListener(_type, fn) { listeners.delete(fn) },
      emit() { for (const fn of [...listeners]) fn() }
    }
    const clock = createVisibilityClock({
      intervalMs: 1000,
      now: () => now,
      doc,
      setIntervalFn(fn) { starts += 1; tickFn = fn; return starts },
      clearIntervalFn() { cleared += 1; tickFn = null }
    })

    let notified = 0
    const unsub = clock.subscribe(() => { notified += 1 })
    ok(clock.isTicking() && starts === 1, '可见时启动定时时钟')
    now = 11_000
    tickFn()
    ok(notified === 1 && clock.read() === 11_000, '可见时按拍推进并通知')

    // 切后台：立刻停表且不再通知
    doc.visibilityState = 'hidden'
    doc.emit()
    ok(!clock.isTicking() && cleared === 1, '页面隐藏时立即停掉定时器')

    // 长时间后恢复可见：立刻同步最新时间戳并补发一次通知，重启定时器
    now = 25_000
    doc.visibilityState = 'visible'
    doc.emit()
    ok(clock.isTicking() && starts === 2, '恢复可见后重启定时器')
    ok(notified === 2 && clock.read() === 25_000, '恢复可见且已过期时一次性补齐通知')

    unsub()
    ok(!clock.isTicking() && listeners.size === 0, '退订最后一个监听者后清理定时器和 visibilitychange')
  }

  // 2. 发送中附件暂存（holdStash）
  {
    const { createAttachmentHoldStash } = await compile('src/renderer/src/features/composer/attachment-hold-stash.ts', { platform: 'neutral' })
    const stash = createAttachmentHoldStash()
    ok(stash.count() === 0, '初始暂存为空')
    const [a, b, tree] = ['A', 'B', 'T'].map((draftKey) => ({ draftKey }))
    stash.hold({ paths: ['a.png'], images: [], others: [] }, a)
    stash.hold({ paths: ['b.md'], images: [], others: [] }, b)
    ok(stash.count() === 2, '发送中连续拖入按顺序进入暂存')
    const released = stash.flush()
    ok(released.length === 2 && released[0].item.paths[0] === 'a.png' && released[1].item.paths[0] === 'b.md', '发送落定后按原顺序释放全部暂存附件')
    ok(released[0].owner === a && released[1].owner === b, '释放时带着拖入那一刻的会话归属')
    ok(stash.count() === 0 && stash.flush().length === 0, '释放后清空暂存，不重复投递')
    stash.hold({ paths: ['c.md'] }, a)
    stash.hold({ paths: ['d.md'] }, b)
    stash.move(a, tree)
    ok(stash.flush().map((held) => held.owner.draftKey).join() === 'T,B', '会话搬进新工作树时，只有原会话名下的附件跟过去')
  }

  // 3. IME 合成后 300ms 赛跑防误发守卫
  {
    const { createCompositionGuard, POST_COMPOSITION_GUARD_MS } = await compile('src/renderer/src/features/composer/composer-keys.ts', { platform: 'neutral' })
    ok(POST_COMPOSITION_GUARD_MS === 300, '合成后防误发窗口为 300ms')
    const guard = createCompositionGuard()
    const enter = (mods = {}) => ({ key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, nativeEvent: {}, preventDefault() {}, ...mods })
    ok(!guard.shouldBlockEnter(enter(), 1000), '未经历输入法合成时正常放行 Enter')
    guard.markCompositionStart()
    guard.markCompositionEnd(2000)
    ok(guard.shouldBlockEnter(enter(), 2120), 'compositionend 后 300ms 内的普通 Enter 被拦截')
    ok(!guard.shouldBlockEnter(enter(), 2200), '窗口消费后第二次主动回车正常放行')
    guard.markCompositionEnd(3000)
    ok(!guard.shouldBlockEnter(enter({ shiftKey: true }), 3100), 'Shift+Enter 换行不被拦截')
    ok(!guard.shouldBlockEnter(enter(), 3300), '超过 300ms 后正常放行')
  }

  // 4. 增量任务计划（scope 引言 + advance 推进）与快照透传
  {
    const { applyTaskRequest, emptyTaskPlan, toTaskPlanEntryData, readTaskPlanEntry } = await compile('src/shared/task-plan.ts', { platform: 'neutral' })
    const { todoSnapshotsFromEntries } = await compile('src/main/todo-snapshots.ts', { platform: 'neutral' })

    const s1 = applyTaskRequest(emptyTaskPlan(), {
      operationId: 'op-1',
      action: 'set',
      scope: '我先连上手机看参考软件的界面结构，再对照我们的手机端列出优化要点给你确认。',
      items: [
        { text: '检查手机连接与仓库状态', status: 'running' },
        { text: '查看参考软件的界面结构', status: 'pending' },
        { text: '梳理我们手机端的现状', status: 'pending' }
      ]
    })
    ok(s1.ok && s1.state.scope?.startsWith('我先连上手机'), 'set 支持写入上下文引言 scope', s1)

    const s2 = applyTaskRequest(s1.state, { operationId: 'op-2', action: 'advance' })
    ok(s2.ok && s2.state.todos[0].status === 'done' && s2.state.todos[1].status === 'running' && s2.state.scope === s1.state.scope, 'advance 自动完成当前 running 并启动下一项且保留 scope', s2)

    const s3 = applyTaskRequest(s2.state, { operationId: 'op-3', action: 'advance', done: [2], start: 3 })
    ok(s3.ok && s3.state.todos[1].status === 'done' && s3.state.todos[2].status === 'running', 'advance 支持显式 done/start 1-based 步骤号推进', s3)

    const replaced = applyTaskRequest(s1.state, { action: 'set', items: [{ text: '新计划' }], operationId: 'op-new' })
    ok(replaced.ok && replaced.state.scope === undefined, '新计划没写引言时不沿用旧计划的引言', replaced)
    const cleared = applyTaskRequest(s1.state, { action: 'clear', operationId: 'op-clear' })
    ok(cleared.ok && cleared.state.scope === undefined, '清空计划时一并清掉引言', cleared)

    const entryData = toTaskPlanEntryData(s3.state)
    const parsed = readTaskPlanEntry(entryData)
    ok(parsed?.scope === s1.state.scope, '任务日志序列化与反序列化完整保留 scope', parsed)

    const snaps = todoSnapshotsFromEntries([
      { type: 'message', message: { role: 'user', content: [{ type: 'text', text: '开始' }] } },
      { type: 'custom', id: 'p1', customType: 'yan-task-plan', round: 1, data: entryData }
    ])
    ok(snaps.length === 1 && snaps[0].scope === s1.state.scope, 'todoSnapshotsFromEntries 透传 scope 到前端快照', snaps)
  }
})

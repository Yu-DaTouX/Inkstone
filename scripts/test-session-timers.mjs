import './lib/test-isolate.mjs'
import { mock } from 'node:test'
import { runSuite, deferred } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { SessionTimers } = await compile('src/main/session-timers.ts')
  const shared = await compile('src/shared/session-timer.ts')
  const { parseHostTextNotice } = await compile('src/shared/host-notice-text.ts')
  const { runTimerCommand } = await compile('src/main/agent-commands/timer-command.ts')
  const { timerRequest, timerResult, createTimerTool } = await import('../resources/pi-extensions/timer-tool.js')
  const MINUTE = 60_000, HOUR = 60 * MINUTE

  const base = new Date(2027, 0, 2, 12, 0, 0).getTime()
  {
    const delay = shared.parseTimerDelay
    ok(delay('4h5m') === 245 * MINUTE && delay('90s') === 90_000 && delay('1.5h') === 90 * MINUTE && delay('2 hours 5 min') === 125 * MINUTE && delay('2d') === 48 * HOUR, '时长写法都认得')
    ok([ '', '5', 'soon', '5x', '-5m', '5m later'].every((text) => delay(text) === null), '写不清的时长不猜')
    const clock = (text) => shared.parseTimerClock(text, base)
    ok(clock('14:30') === base + 150 * MINUTE && clock('11:00') === new Date(2027, 0, 3, 11).getTime(), '钟点取下一次，过了就是明天')
    ok(clock('2027-01-05 9:05') === new Date(2027, 0, 5, 9, 5).getTime() && clock('2027-01-05T09:05:00Z') === Date.UTC(2027, 0, 5, 9, 5) && clock('25:00') === null && clock('tomorrow') === null, '日期按本机时间，带时区照时区算')
  }

  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: base })
  const tick = async (ms) => { mock.timers.tick(ms); for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve)) }
  const pass = async (ms) => { for (let left = ms; left > 0; left -= 30_000) await tick(Math.min(30_000, left)) }
  let service, disk = '', sent, stopped = new Set(), reply, shown, errors, saveFails = false
  const boot = (saved = '') => {
    service?.stop()
    sent = []; errors = []; reply = () => 'sent'
    service = new SessionTimers({
      save: (json) => { if (saveFails) throw new Error('disk full'); disk = json },
      publish: (list) => { shown = list },
      isStopped: (id) => stopped.has(id),
      deliver: async (id, timers, has) => { const result = await reply(id, timers, has); if (result === 'sent') sent.push({ id, at: Date.now(), notes: timers.map((timer) => timer.note) }); return result },
      error: (error) => errors.push(error)
    })
    service.load(saved)
    service.wake()
  }
  const add = (sessionId, ms, note = sessionId) => service.add({ sessionId, note, fireAt: Date.now() + ms })
  try {
    boot()
    const first = add('a', 10 * MINUTE)
    ok(/^tm-[0-9a-f]{8}$/.test(first.id) && shown.length === 1 && disk.includes(first.id), '设好就存盘并显示')
    await pass(10 * MINUTE - 1)
    ok(!sent.length, '没到点不动')
    await tick(1)
    ok(sent.length === 1 && sent[0].at === first.fireAt && !shown.length && !disk.includes(first.id), '准点唤醒一次，随后清掉')

    add('a', 5 * MINUTE, 'one'); add('a', 5 * MINUTE, 'two'); add('b', 5 * MINUTE)
    await pass(5 * MINUTE); await tick(0)
    ok(sent.length === 2 && sent[1].notes.join() === 'one,two', '同一会话同时到点合成一条')
    await tick(5_000)
    ok(sent.length === 3 && sent[2].id === 'b' && sent[2].at - sent[1].at === 5_000, '不同会话隔开几秒，不一起开工')

    boot(); add('a', 2 * HOUR); await pass(HOUR)
    boot(disk)
    await pass(HOUR)
    ok(sent.length === 1, '退出重开后按原来的时间到点')
    boot(disk); await pass(HOUR)
    ok(!sent.length, '再重开不会重复唤醒')

    boot(); add('a', HOUR); await pass(30 * MINUTE)
    service.suspend(); mock.timers.tick(2 * HOUR); await tick(0)
    ok(!sent.length, '休眠时不发')
    service.wake(); await tick(0)
    ok(sent.length === 1, '醒来补上错过的')

    boot(); add('a', HOUR); service.suspend(); await tick(14 * HOUR); service.wake(); await tick(0)
    ok(!sent.length && shown[0].held === 'late' && !service.waiting('a'), '错过超过 12 小时不自动开工，等用户定')
    boot(disk); await pass(HOUR)
    ok(!sent.length && service.snapshot()[0].held === 'late', '重开后仍等用户')
    service.fireNow(service.snapshot()[0].id); await tick(0)
    ok(sent.length === 1 && !shown.length, '点现在继续就开工')

    boot(); stopped.add('a'); add('a', MINUTE); add('b', MINUTE)
    await pass(MINUTE)
    ok(sent.length === 1 && sent[0].id === 'b' && shown[0].held === 'stopped', '用户停掉的会话不自动开工，不挡别的会话')
    stopped.delete('a'); await pass(MINUTE)
    ok(sent.length === 2 && sent[1].id === 'a', '用户再发言后补上')

    boot(); reply = () => 'wait'; add('a', MINUTE)
    await pass(HOUR)
    ok(!sent.length && shown.length === 1 && !shown[0].held, '会话暂时不方便就一直等，不算失败')
    reply = () => 'sent'; await pass(MINUTE)
    ok(sent.length === 1, '空出来后送到')

    boot(); let tries = 0
    reply = () => { tries += 1; throw new Error('no') }
    add('a', MINUTE); await pass(HOUR)
    ok(tries === 20 && shown[0].held === 'failed' && errors.length === 20, '一直出错，二十次后停下等用户')
    reply = () => 'gone'; service.fireNow(shown[0].id); await tick(0)
    ok(!shown.length, '会话已经没了就清掉')

    boot(); const keep = add('a', HOUR), drop = add('a', HOUR), other = add('b', HOUR)
    ok(!service.cancel(drop.id, 'b') && service.cancel(drop.id, 'a') && shown.length === 2, '别的会话取消不了，自己能取消')
    service.cancelSession('a'); await pass(HOUR)
    ok(sent.length === 1 && sent[0].id === 'b' && !service.list('a').some((timer) => timer.id === keep.id) && !service.snapshot().some((timer) => timer.id === other.id), '归档删除会话时一并取消')

    boot(); const gate = deferred(); let seen
    reply = async (_id, timers, has) => { await gate.promise; seen = has(timers[0].id); return 'wait' }
    const late = add('a', MINUTE); await pass(MINUTE)
    service.cancel(late.id); gate.resolve(); await tick(0)
    ok(seen === false && !shown.length, '正要送出时被取消，送的一方看得到')

    boot(); saveFails = true
    let refused = false
    try { add('a', HOUR) } catch { refused = true }
    saveFails = false
    ok(refused && !service.snapshot().length, '存不下就不算设成')

    boot(JSON.stringify({ version: 1, timers: [{ id: 'bad' }, { id: 'tm-00000000', sessionId: '../x', note: 'n', createdAt: 1, fireAt: 2 }, null] }))
    ok(!service.snapshot().length, '坏数据丢掉')
    boot('{'); ok(!service.snapshot().length, '坏文件不影响启动')

    boot()
    const run = (command, params, session = 'a') => { try { return runTimerCommand(service, session, command, params).summary } catch (error) { return error } }
    const set = run('timer.set', { after: '4h5m', note: 'check release' })
    ok(set.kind === 'timer-set' && set.at === '2027-01-' + shared.localMinute(Date.now() + 245 * MINUTE).slice(8) && set.in === '4h 5m', '命令设好后报到点时间')
    ok(['30s', '31d', 'soon'].every((after) => run('timer.set', { after, note: 'n' }).code === 'bad_params') && run('timer.set', { after: '5m' }).code === 'bad_params' &&
      run('timer.set', { note: 'n' }).code === 'bad_params' && run('timer.set', { after: '5m', at: '14:30', note: 'n' }).code === 'bad_params', '太短、太长、缺备忘、缺时间都说明原因')
    for (let i = 0; i < 4; i += 1) run('timer.set', { after: '5m', note: 'n' })
    ok(run('timer.set', { after: '5m', note: 'n' }).code === 'timer_limit' && run('timer.set', { after: '5m', note: 'n' }, 'b').id, '每个会话最多五个')
    ok(run('timer.list', {}).count === 5 && run('timer.list', {}, 'c').count === 0 && run('timer.cancel', { id: set.id }, 'b').code === 'timer_not_found' && run('timer.cancel', { id: set.id }).id === set.id, '只看得到、取消得了本会话的')
    let unavailable
    try { runTimerCommand(undefined, 'a', 'timer.list', {}) } catch (error) { unavailable = error.code }
    ok(unavailable === 'timer_unavailable', '没有桌面调度时说明不可用')

    const timer = { id: 'tm-1a2b3c4d', sessionId: 'a', note: '看 "发布"\n再部署', createdAt: base, fireAt: base }
    const notice = shared.buildTimerNotice([timer, { ...timer, id: 'tm-2', note: 'two' }], base + 3 * HOUR)
    const parsed = parseHostTextNotice(notice)
    ok(parsed.kind === 'timer' && parsed.notes.join('|') === '看 "发布"\n再部署|two' && notice.includes('晚了 3h') && notice.includes('不是用户的新消息'), '到点通知带备忘和迟到时间，并声明不是用户发言')
    ok(!shared.buildTimerNotice([timer], base + 1_000).includes('晚了'), '准点不提迟到')
  } finally {
    service?.stop()
    mock.timers.reset()
  }

  {
    ok(timerRequest({}).command === 'timer.list' && timerRequest({ cancel: 'tm-1' }).params.id === 'tm-1' && timerRequest({ after: '5m', note: 'n' }).command === 'timer.set', '工具参数对应三个动作')
    const calls = []
    const tool = createTimerTool(async (request) => { calls.push(request); return { ok: true, summary: { kind: 'timer-set', id: 'tm-1', at: 'X', in: '5m', note: 'n' } } })
    const result = await tool.execute('call-1', { after: '5m', note: 'n' }, undefined, undefined, { cwd: '/w' })
    ok(calls[0].toolCallId === 'call-1' && result.content[0].text.includes('Finish this turn now') && !result.isError, '设好后让模型结束本轮')
    ok(timerResult({ ok: false, error: 'no', code: 'x' }).isError && timerResult({ ok: true, summary: { kind: 'timer-list', timers: [] } }).content[0].text.startsWith('No timers'), '出错和空列表有话说')
  }
})

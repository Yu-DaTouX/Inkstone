import './lib/test-isolate.mjs'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const mod = await compile(null, {
    stdin: {
      contents: "export * from './src/main/exit-snapshot.ts'\nexport { rememberSession } from './src/main/session-layout.ts'\nexport { RunnerVisibility } from './src/main/runner-reclaim.ts'\n",
      resolveDir: resolve('.'),
      loader: 'ts'
    },
    external: ['electron']
  })
  const sessions = process.env.YAN_SESSIONS_DIR
  const dir = join(sessions, '--C--work--')
  mkdirSync(dir, { recursive: true })
  const line = (role, extra = {}) => JSON.stringify({ type: 'message', timestamp: '2026-11-16T00:00:00.000Z', message: { role, ...extra } })
  const sessionFile = (name, lines) => {
    const file = join(dir, `${name}.jsonl`)
    writeFileSync(file, `${lines.join('\n')}\n`)
    return file
  }
  const status = (file, running) => ({
    id: 'r1', runId: 'r1', sessionId: 's1', sessionFile: file, generation: 1, cwd: 'C:/work',
    running, waiting: false, failed: false, conn: 'ready', createdAt: 1, lastActiveAt: 2, isActive: true
  })

  ok((await mod.restorePreviousSession()) === undefined && mod.takeRestoreNotice() === undefined, '没有快照也没有会话记录时不恢复、不提示')

  const done = sessionFile('done', [line('user'), line('assistant', { stopReason: 'stop' })])
  await mod.writeExitSnapshot('save', [status(done, false)])
  const clean = await mod.restorePreviousSession()
  ok(clean?.sessionFile === done && clean.interrupted === false, '快照里的已结束会话按原文件恢复')
  ok(mod.takeRestoreNotice() === undefined, '正常结束的会话不提示')
  ok(!existsSync(mod.EXIT_SNAPSHOT_FILE), '读取后清掉退出快照')

  const old = sessionFile('old', [line('assistant', { stopReason: 'stop' })])
  const recent = { ...status(done, false), lastActiveAt: 100 }
  const idle = { ...status(old, false), id: 'old', sessionId: 'old' }
  const visibility = new mod.RunnerVisibility()
  visibility.update([{ sessionFile: done }, { sessionFile: old, focused: true }])
  ok(visibility.focusedFile === old, '分屏按焦点标记而非列表顺序取文件')
  await mod.writeExitSnapshot('save', [recent], visibility.focusedFile)
  ok((await mod.restorePreviousSession())?.sessionFile === old, '侧栏只查看未激活的旧会话也能恢复')
  visibility.update([{ sessionFile: old, focused: true }])
  await mod.writeExitSnapshot('save', [idle, recent], visibility.focusedFile)
  ok((await mod.restorePreviousSession())?.sessionFile === old, '关闭最近活动的右格后恢复左格')
  visibility.update([{ sessionFile: old }, { sessionId: 'blank', focused: true }])
  ok(visibility.focusedFile === undefined, '空白焦点格不沿用上次文件或借用另一格')
  writeFileSync(mod.EXIT_SNAPSHOT_FILE, JSON.stringify({ version: 1, mode: 'save', runners: [idle, recent] }))
  ok((await mod.restorePreviousSession())?.sessionFile === done, '旧格式仍按最后活动时间恢复')
  await mod.writeExitSnapshot('save', [recent], join(dir, 'gone.jsonl'))
  ok((await mod.restorePreviousSession())?.sessionFile === done, '显示文件缺失时回退到原顺序')
  await mod.rememberSession({ sessionId: 'old', sessionFile: old, cwd: 'C:/work', archived: true })
  await mod.writeExitSnapshot('save', [recent, { ...idle, lastActiveAt: 200 }], old)
  ok((await mod.restorePreviousSession())?.sessionFile === done, '已归档的焦点会话不从空闲实例重新选中')

  await mod.writeExitSnapshot('interrupt', [status(done, true)], sessionFile('other', [line('user')]))
  const running = await mod.restorePreviousSession()
  ok(running?.sessionFile === done && running.interrupted === true, '退出时仍在运行的会话标为中断')
  const notice = mod.takeRestoreNotice()
  ok(typeof notice === 'string' && notice.length > 0, '中断恢复给出一次提示')
  ok(mod.takeRestoreNotice() === undefined, '提示取走后不重复')

  const halfway = sessionFile('halfway', [line('assistant', { stopReason: 'stop' }), line('user')])
  await mod.writeExitSnapshot('save', [status(halfway, false)])
  ok((await mod.restorePreviousSession())?.interrupted === true && !!mod.takeRestoreNotice(), '会话尾停在用户消息时视为中断')

  const outside = join(process.env.YAN_DATA_DIR, 'outside.jsonl')
  writeFileSync(outside, `${line('user')}\n`)
  await mod.writeExitSnapshot('save', [status(outside, true)])
  ok((await mod.restorePreviousSession()) === undefined && mod.takeRestoreNotice() === undefined, '会话目录外的文件不恢复')

  const missing = join(dir, 'missing.jsonl')
  await mod.writeExitSnapshot('save', [status(done, false), { ...status(missing, true), lastActiveAt: 10 }])
  const second = await mod.restorePreviousSession()
  ok(second?.sessionFile === done && second.interrupted === false, '退出快照首选缺失时恢复下一可用会话')

  await mod.rememberSession({ sessionId: 'layout-1', sessionFile: done, cwd: 'C:/work' })
  await mod.rememberSession({ sessionId: 'layout-2', sessionFile: missing, cwd: 'C:/work', opened: true })
  const fromLayout = await mod.restorePreviousSession()
  ok(fromLayout?.sessionFile === done && fromLayout.interrupted === false, '没有快照时按最近打开的会话恢复')

  const moved = sessionFile('moved', [JSON.stringify({ type: 'session', id: 'sid-moved-1' }), line('user'), line('assistant', { stopReason: 'stop' })])
  await mod.writeExitSnapshot('save', [{ ...status('E:\\inkstone-data\\pi-agent\\sessions\\--C--work--\\moved.jsonl', false), sessionId: 'sid-moved-1' }])
  const relocatedByTail = await mod.restorePreviousSession()
  ok(relocatedByTail?.sessionFile === moved && relocatedByTail.interrupted === false, '便携换盘符后按尾路径自动恢复退出快照会话')

  await mod.writeExitSnapshot('save', [{ ...status('E:\\old\\--other--\\renamed.jsonl', false), sessionId: 'sid-moved-1' }])
  const relocatedById = await mod.restorePreviousSession()
  ok(relocatedById?.sessionFile === moved && relocatedById.interrupted === false, '旧路径改名后按 sessionId 自动恢复退出快照会话')
})

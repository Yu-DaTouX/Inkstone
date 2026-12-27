import './lib/test-isolate.mjs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const fakeWindow = (state) => Object.assign(new EventEmitter(), {
  calls: [],
  isDestroyed: () => false,
  // 真实窗口最小化时 isVisible() 也是 false
  isVisible: () => state.visible && state.minimized !== true,
  isMinimized: () => state.minimized === true,
  isFocused: () => state.focused === true,
  maximize() { this.calls.push('maximize') },
  minimize() { this.calls.push('minimize') },
  showInactive() { this.calls.push('showInactive') }
})

await runSuite(import.meta.url, async (ok, compile) => {
  const directory = await mkdtemp(join(tmpdir(), 'inkstone-update-idle-'))
  const host = { directory, windows: [] }
  globalThis.__updateIdle = host
  try {
    const idle = await compile('src/main/update-idle.ts', { electron: 'const m=globalThis.__updateIdle;export const app={getPath:()=>m.directory};export class BrowserWindow{static getAllWindows(){return m.windows}}' })

    let now = 1000
    const main = { visible: true }
    const pet = { visible: false }
    host.windows = [fakeWindow(main), fakeWindow(pet)]
    const clock = idle.createWindowAwayClock(() => now)
    ok(clock.ms() === null, '有窗口开着时不计时')
    main.visible = false
    clock.note()
    now += 5000
    ok(clock.ms() === 5000, '全部窗口收起后开始计时')
    main.visible = true
    clock.note()
    main.visible = false
    ok(clock.ms() === 0, '中间打开过窗口就重新计时')
    main.visible = true
    main.minimized = true
    now += 10
    ok(clock.ms() === 10, '最小化也算收起')

    const release = idle.holdIdleUpdate()
    ok(idle.idleUpdateHeld(), '后台安装任务期间拦住空闲更新')
    release()
    release()
    ok(!idle.idleUpdateHeld(), '任务结束后放开')

    ok(idle.resumedViewOf(null) === 'tray' && idle.resumedViewOf(fakeWindow({ visible: false })) === 'tray', '在托盘就回托盘')
    ok(idle.resumedViewOf(fakeWindow({ visible: true, minimized: true })) === 'minimized' && idle.resumedViewOf(fakeWindow({ visible: true })) === 'minimized', '最小化或开着没在用，停在任务栏')
    ok(idle.resumedViewOf(fakeWindow({ visible: true, focused: true })) === 'inactive', '原来在最前面就显示，但不抢焦点')

    const state = { visible: true, minimized: true }
    const barThenTray = fakeWindow(state)
    idle.trackTray(barThenTray)
    ok(idle.resumedViewOf(barThenTray) === 'minimized', '最小化的窗口回任务栏')
    barThenTray.emit('hide')
    ok(idle.resumedViewOf(barThenTray) === 'tray', '最小化后又收进托盘，回托盘')
    barThenTray.emit('show')
    ok(idle.resumedViewOf(barThenTray) === 'minimized', '再显示过就不算在托盘')

    const file = join(directory, 'update-resume.json')
    await idle.writeUpdateResume('tray')
    ok(idle.takeUpdateResume(['砚.exe', '--updated']) === 'tray' && !existsSync(file) && idle.takeUpdateResume(['--updated']) === null, '安装器重开时按原样恢复，只用一次')
    await idle.writeUpdateResume('tray')
    ok(idle.takeUpdateResume(['砚.exe']) === null && !existsSync(file), '用户自己点开的照常显示')
    await idle.writeUpdateResume('tray')
    ok(idle.takeUpdateResume(['--updated'], Date.now() + 11 * 60_000) === null, '记录过期不用')
    await writeFile(file, '{broken')
    ok(idle.takeUpdateResume(['--updated']) === null, '记录损坏时照常显示')

    const tray = fakeWindow({ visible: false })
    idle.showResumedWindow(tray, 'tray', true)
    ok(tray.calls.length === 0, '留在托盘时不显示窗口，也不因最大化弹出来')
    tray.emit('show')
    tray.emit('show')
    ok(tray.calls.join() === 'maximize', '之后点开时恢复最大化一次')
    const bar = fakeWindow({ visible: false })
    idle.showResumedWindow(bar, 'minimized', false)
    ok(bar.calls.join() === 'minimize', '停在任务栏')
    const front = fakeWindow({ visible: false })
    idle.showResumedWindow(front, 'inactive', true)
    ok(front.calls.join() === 'showInactive', '显示但不抢焦点')
    front.emit('focus')
    ok(front.calls.join() === 'showInactive,maximize', '点到窗口后再恢复最大化')
    const opened = fakeWindow({ visible: true })
    idle.showResumedWindow(opened, 'tray', false)
    ok(opened.calls.length === 0, '用户已经点开就不再收起')

    const hold = await compile('src/renderer/src/features/update/update-hold.ts')
    const image = (id, size) => ({ id, name: 'a.png', mimeType: 'image/png', size, kind: 'image', data: 'x'.repeat(size), preview: '' })
    const calm = { quotaResume: null, attachments: [], sessionRuntimes: {} }
    ok(!hold.restartWouldLose(calm, () => ({})), '没有草稿时不拦')
    ok(hold.restartWouldLose({ ...calm, quotaResume: { sessionId: 's' } }, () => ({})), '等额度续跑时拦住')
    ok(hold.restartWouldLose({ ...calm, attachments: [image('a', 1_200_000)] }, () => ({})), '当前输入框里有存不下的大图时拦住')
    const small = [image('b', 100)]
    const runtimes = { s1: { draftAttachments: small }, s2: { draftAttachments: [] } }
    ok(!hold.restartWouldLose({ ...calm, sessionRuntimes: runtimes }, () => ({ s1: { text: '', attachments: small, at: 1 } })), '小图已存好就不拦')
    ok(hold.restartWouldLose({ ...calm, sessionRuntimes: runtimes }, () => ({})), '草稿被挤掉、没存上时拦住')
  } finally {
    delete globalThis.__updateIdle
    await rm(directory, { recursive: true, force: true })
  }
})

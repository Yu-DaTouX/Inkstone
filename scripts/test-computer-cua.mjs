import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

const { CuaDesktop, cuaTools } = await importTestBundle({ entryPoints: ['src/main/mcp/cua-desktop.ts'] })
const win = { pid: 7, window_id: 9, app_name: 'Panel.exe', title: 'Form', bounds: { x: 1, y: 1, width: 300, height: 200 } }
let value = '',
  version = 0,
  title = win.title,
  saveLabel = 'Save'
let fail = false
let reformat = false
const calls = []
const invoke = async (name, args, write) => {
  if (name === 'list_windows') return { structuredContent: { windows: [win] } }
  if (name === 'get_window_state') {
    version++
    return {
      ...(args.include_screenshot ? { content: [{ type: 'image', data: 'frame' + version, mimeType: 'image/png' }] } : {}),
      structuredContent: {
        ...win,
        ...(args.include_screenshot ? { screenshot_width: 300, screenshot_height: 200 } : {}),
        window_title: title,
        window_bounds: win.bounds,
        elements: [
          { role: 'Edit', actions: ['set_value'], value, label: 'Name', element_index: 0, element_token: version + ':0' },
          { role: 'Button', label: saveLabel, element_index: 1, element_token: version + ':1' },
          {
            role: 'Edit',
            is_password: true,
            actions: ['set_value'],
            label: 'Hidden',
            value: 'private-test',
            element_index: 2,
            element_token: version + ':2'
          },
          { role: 'Group', actions: ['text'], label: 'Composer', element_index: 3, element_token: version + ':3' }
        ]
      }
    }
  }
  assert(write)
  calls.push({ name, args })
  if (fail) return { isError: true, content: [{ type: 'text', text: 'refused' }] }
  if (name === 'set_value' && !args.element_token.endsWith(':2')) value = reformat ? args.value.toUpperCase() : args.value
  return { content: [{ type: 'text', text: 'sent' }] }
}
const desktop = new CuaDesktop()
desktop.showWindow = async () => ({ others: [] })
const call = (n, args = {}) => desktop.call(n, args, invoke)
const snapshot = async () => {
  const out = (await call('Snapshot', { window: '7:9' })).content[0].text
  assert(!out.includes('private-test'))
  assert.match(out, /\[#\d+\] Edit "Hidden" \[protected\]/, 'password fields get a label but keep their value hidden')
  return Number(out.match(/\[#(\d+)\]/)[1])
}
assert.equal(cuaTools.length, 14)
assert.equal(cuaTools.find((t) => t.name === 'Type').annotations.destructiveHint, true)
assert.match((await call('Snapshot')).content[0].text, /7:9/)
await assert.rejects(call('run_script', { code: '1' }))
await assert.rejects(call('Screenshot', { screenshot_out_file: 'x' }))
await assert.rejects(call('Click', { loc: [10, 20] }))
let label = await snapshot()
assert.match(desktop.approval('Type', { label, text: 'abc' }), /Panel.exe/)
await call('Type', { label, text: '砚' })
assert.equal(value, '砚')
assert.deepEqual(calls[0], {
  name: 'set_value',
  args: { pid: 7, window_id: 9, element_token: '2:0', value: '砚', delivery_mode: 'background' }
})
await assert.rejects(call('Type', { label, text: 'again' }))
label = await snapshot()
await assert.rejects(call('Type', { label, text: 'overwrite' }))
label = await snapshot()
value = 'user changed during approval'
await call('Click', { label: label + 1 })
assert.equal(calls.at(-1).name, 'click', 'other rows changing (players, timers) does not block the target')
label = await snapshot()
saveLabel = 'Saved'
await assert.rejects(call('Click', { label: label + 1 }), /变化|changed/, 'the target control itself changed')
saveLabel = 'Save'
label = await snapshot()
title = 'Different'
await call('Click', { label: label + 1 })
assert.equal(calls.at(-1).name, 'click', 'title changes (current song, unsaved marks) do not block labelled actions')
title = win.title
label = await snapshot()
assert.match((await call('Type', { label: label + 2, text: 'pw', clear: true })).content[0].text, /read back/)
assert.equal(calls[3].name, 'set_value', 'password fields accept background fills; masked readback is not compared')
label = await snapshot()
await assert.rejects(call('Type', { label: label + 3, text: '哈喽' }), /Rich text.*foreground:true/, 'contenteditable composers point to foreground typing')
label = await snapshot()
await assert.rejects(call('Type', { label: label + 1, text: 'x' }), /plain text field/)
label = await snapshot()
await call('ControlStatus', { release: true })
await assert.rejects(call('Click', { label: label + 1 }))
assert.equal(calls.length, 4)
label = await snapshot()
fail = true
await assert.rejects(call('Click', { label: label + 1 }), /rejected/)
assert.equal(calls.length, 5, 'no automatic retry in foreground')
assert.equal(calls[4].args.delivery_mode, 'background')
label = await snapshot()
const ctrl = new AbortController()
ctrl.abort()
await assert.rejects(desktop.call('Type', { text: 'abc', clear: true, label }, invoke, ctrl.signal))
assert.equal(calls.length, 5)
await assert.rejects(call('App', { mode: 'launch', name: 'fixture' }), /requires approval/)
label = await snapshot()
await assert.rejects(call('Click', { label: label + 1, foreground: true }), /requires approval/)
assert.equal(calls.length, 5)

assert.equal(await desktop.observeTarget('Snapshot', {}, invoke), null, 'window list needs no target')
assert.deepEqual(await desktop.observeTarget('Snapshot', { window: 'panel' }, invoke), { label: 'Panel.exe', app: 'Panel.exe' })
assert.equal((await desktop.observeTarget('Screenshot', {}, invoke)).app, undefined)
assert.deepEqual(await desktop.observeTarget('WaitFor', { window_name: 'Missing' }, invoke), { label: '"Missing"' })
assert.equal(await desktop.observeTarget('Snapshot', { window: 'Missing' }, invoke), null)
await assert.rejects(desktop.call('Snapshot', { window: '7:9' }, invoke, undefined, false, 'Other.exe'), /变化|changed/)
assert.match((await desktop.call('Snapshot', { window: '7:9' }, invoke, undefined, false, 'Panel.exe')).content[0].text, /7:9/)
fail = false
await call('Snapshot', { window: '7:9', use_vision: true })
await call('Click', { loc: [10, 20] })
assert.deepEqual([calls.at(-1).args.x, calls.at(-1).args.y], [10, 20], 'a changed frame within the age limit still allows coordinates')
await call('Snapshot', { window: '7:9', use_vision: true })
desktop.view.at -= 61_000
await assert.rejects(call('Click', { loc: [10, 20] }), /older than 60 s/, 'stale screenshots cannot drive coordinates')
await call('Snapshot', { window: '7:9' })
await assert.rejects(call('Click', { loc: [10, 20] }), /screenshot of this window/, 'loc without a window image says what to capture')
await call('Snapshot', { window: '7:9', use_vision: true })
await assert.rejects(call('Click', { loc: [300, 20] }), /outside the window screenshot \(300x200 px\)/, 'coordinates stay inside the screenshot')
const refusing = async (name, args, write) => name === 'scroll'
  ? { isError: true, content: [{ type: 'text', text: 'refused' }], structuredContent: { code: 'background_unavailable', effect: 'refused' } }
  : name === 'launch_app' ? { content: [{ type: 'text', text: 'launched' }], structuredContent: { name: 'shell:AppsFolder\\D:\\CloudMusic\\cloudmusic.exe', pid: 1 } }
  : invoke(name, args, write)
await desktop.call('Snapshot', { window: '7:9' }, refusing)
await assert.rejects(desktop.call('Scroll', { direction: 'down' }, refusing), /ignores background scroll.*by label.*foreground:true/)
await desktop.call('App', { mode: 'launch', name: '网易云音乐' }, refusing, undefined, true)
assert.equal(desktop.lastLaunchApp, 'cloudmusic', 'launch records the executable stem, not the hand-off pid')
reformat = true
await desktop.call('Snapshot', { window: '7:9' }, invoke)
const typed = await desktop.call('Type', { label: desktop.view.base, text: 'abc', clear: true }, invoke)
assert.match(typed.content[0].text, /now reads "ABC".*do not retype/, 'a reformatted readback is reported, not treated as a failed write')
reformat = false
await desktop.call('Snapshot', { window: '7:9' }, invoke)
await call('Click', { label: desktop.view.base + 1 })
assert.match(desktop.approval('Shortcut', { shortcut: 'enter' }), /"window":"7:9"/, 'approval for a key after an action names that window')
assert.match(desktop.approval('App', { mode: 'switch', name: '7:9' }), /"window":"7:9"/)
assert.throws(() => desktop.approval('Click', { label: 1 }), /请先对目标窗口 Snapshot|Snapshot the target window first/)
await call('Shortcut', { shortcut: 'enter' })
assert.deepEqual([calls.at(-1).name, calls.at(-1).args.key, calls.at(-1).args.target.window_id], ['press_key', 'enter', 9], 'a shortcut right after an action reuses that window')
await assert.rejects(call('Click', { label: 1 }), /请先对目标窗口 Snapshot|Snapshot the target window first/, 'labels still need a fresh snapshot')
await call('ControlStatus', { release: true })
await assert.rejects(call('Shortcut', { shortcut: 'enter' }), /请先对目标窗口 Snapshot|Snapshot the target window first/, 'release forgets the window')
const launches = calls.filter((c) => c.name === 'launch_app').length
desktop.showWindow = async (target) => target === 'qq' ? { shown: { pid: 3, hwnd: 4, state: 'hidden', title: 'QQ' }, others: [] } : { others: [] }
assert.match((await call('App', { mode: 'launch', name: 'QQ' })).content[0].text, /Already running: showed its hidden window 3:4/)
assert.equal(calls.filter((c) => c.name === 'launch_app').length, launches, 'a tray app is reopened, not launched again')
assert.equal(desktop.lastLaunchApp, 'qq')
const asked = []
desktop.showWindow = async (target) => {
  asked.push(target)
  if (target === 'Ghost') return { others: [] }
  if (target === 'Open') return { others: [{ pid: 5, hwnd: 6, state: 'visible', title: 'Open' }] }
  return { shown: { pid: 7, hwnd: 9, state: 'hidden', title: 'QQ' }, others: [{ pid: 7, hwnd: 10, state: 'hidden', title: 'QQ' }] }
}
assert.equal(desktop.approval('App', { mode: 'show', name: 'QQ' }), '', 'show needs no observed window, like launch')
const shown = (await call('App', { mode: 'show', name: 'QQ.exe' })).content[0].text
assert.match(shown, /Shown 7:9 "QQ" without taking focus[\s\S]*7:10 "QQ" hidden/, 'reports the shown window and other candidates')
assert.equal(desktop.lastLaunchApp, 'qq', 'show records the app so its windows stay readable')
assert.match((await call('App', { mode: 'show', name: 'Open' })).content[0].text, /Already visible[\s\S]*5:6/)
await assert.rejects(call('App', { mode: 'show', name: 'Ghost' }), /No window found.*launch the app/)
await assert.rejects(call('App', { mode: 'show' }), /Missing application/)
assert.deepEqual(asked, ['QQ.exe', 'Open', 'Ghost'])
console.log('Cua window scoping, stale labels, closed tools, input verification, cancellation and no replay passed')

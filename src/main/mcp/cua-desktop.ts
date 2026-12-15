import { createHash, randomInt } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { COMPUTER_TOOLS } from '../../../resources/pi-extensions/computer-spec.mjs'
import { checkToolArguments, classifyMcpResult, mcpImageParts, type McpToolDescriptor } from '../../shared/mcp'
import { pick } from '../../shared/ui-lang'
import { showHiddenWindow, type HiddenWindow, type ShowWindowResult } from './hidden-window'

type Args = Record<string, unknown>
type Box = { x: number; y: number; width: number; height: number }
type Target = { pid: number; window_id: number; app_name: string; title: string; bounds: Box }
type Row = {
  element_index: number
  element_token: string
  role: string
  label?: string
  value?: string
  enabled?: boolean
  frame?: unknown
  is_password?: boolean
  selected?: boolean
  actions?: string[]
  parent_index?: number
}
type State = {
  pid: number
  window_id: number
  window_title: string
  app_name: string
  window_bounds: Box
  elements: Row[]
  observations?: Row[]
  truncated?: boolean
  screenshot_width?: number
  screenshot_height?: number
  screenshot_composited?: boolean
  screenshot_occluded?: boolean
}
type View = { state: State; base: number; imageHash?: string; at: number }
// Coordinates come from a screenshot; dynamic windows never match pixel-for-pixel, so bound the screenshot age instead.
const LOC_MAX_AGE_MS = 60_000
type Invoke = (tool: string, args: Args, write: boolean) => Promise<unknown>
const reads = new Set(['Snapshot', 'Screenshot', 'DisplayInventory', 'Wait', 'WaitFor', 'ControlStatus'])
export const cuaTools: McpToolDescriptor[] = COMPUTER_TOOLS.map(({ tool, description, properties, required }) => ({
  name: tool,
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { readOnlyHint: reads.has(tool), destructiveHint: !reads.has(tool) }
}))
const result = (text: string, raw?: unknown) => ({
  content: [{ type: 'text', text }, ...mcpImageParts(raw).map(({ data, mimeType }) => ({ type: 'image', data, mimeType }))]
})
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const noSnapshot = () =>
  new Error(pick('没有可用的窗口观察：每次操作后标签会失效，请先对目标窗口 Snapshot。', 'No current window snapshot: labels expire after each action. Snapshot the target window first.'))
// Window-level actions (keys, switch, resize) carry no labels, so they may follow the previous action without a new Snapshot.
const windowLevel = (tool: string, args: Args) => tool === 'Shortcut' || (tool === 'App' && (args.mode === 'switch' || args.mode === 'resize'))
const changed = () =>
  new Error(pick('窗口或控件已变化，请重新观察。', 'Window or control changed. Take a fresh window snapshot.'))
const key = (w: { pid: number; window_id: number }) => w.pid + ':' + w.window_id
// Titles track content (current song, unsaved-changes marks) and bounds move on activation; labels are pinned by rowIdentity instead.
const identity = (s: State) => JSON.stringify([key(s), s.app_name])
const rowIdentity = (r: Row) => [
  r.element_index,
  r.role,
  r.label,
  r.frame,
  r.enabled,
  r.is_password,
  r.parent_index,
  r.actions
]
const quote = (s?: string) => JSON.stringify((s ?? '').slice(0, 320))
const point = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(Number.isSafeInteger)
function element(view: View, label: unknown): Row {
  const row = view.state.elements.find((r) => view.base + r.element_index === label)
  if (!row?.element_token || row.enabled === false) throw changed()
  return row
}

function validate(tool: string, args: Args): void {
  const spec = COMPUTER_TOOLS.find((t) => t.tool === tool)
  if (!spec || Object.keys(args).some((k) => !Object.hasOwn(spec.properties, k)))
    throw new Error('Unsupported computer action or argument')
  const check = checkToolArguments(cuaTools.find((t) => t.name === tool)?.inputSchema, args)
  if (!check.ok) throw new Error('Invalid arguments: ' + [...check.missing, ...check.typeErrors].join(', '))
  for (const [k, v] of Object.entries(args)) {
    const prop = spec.properties[k]
    if (v == null || (prop.enum && !prop.enum.includes(String(v))) || (typeof v === 'number' && !Number.isFinite(v)))
      throw new Error('Invalid ' + k)
  }
  if (args.label !== undefined && args.loc !== undefined) throw new Error('Specify label or loc, not both')
}

async function runTool(invoke: Invoke, name: string, params: Args, write = false, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const raw = await invoke(name, params, write)
  const { toolError, text } = classifyMcpResult(raw)
  if (toolError) {
    const code = String((raw as { structuredContent?: Args }).structuredContent?.code ?? '')
    // Chromium/CEF surfaces drop posted wheel and key events; the driver reports it instead of fronting the window.
    if (code === 'background_unavailable')
      throw new Error(
        'This window ignores background ' + name + '. Off-screen items are already in the snapshot: act on them by label without scrolling, or retry with foreground:true (asks the user).'
      )
    throw new Error('Cua Driver rejected ' + name + (/^[a-z_]{1,40}$/.test(code) ? ' (' + code + ')' : '') + '. Observe before retrying. No automatic foreground retry.')
  }
  return { raw, text, data: (raw as { structuredContent?: Args }).structuredContent }
}

async function listWindows(invoke: Invoke, filter = '', signal?: AbortSignal): Promise<Target[]> {
  const { data } = await runTool(invoke, 'list_windows', {}, false, signal)
  if (!Array.isArray(data?.windows)) throw new Error('Missing window list')
  const all = (data.windows as Target[]).filter((w) => Number.isSafeInteger(w.pid) && Number.isSafeInteger(w.window_id))
  if (!filter) return all
  const exact = all.filter((w) => key(w) === filter)
  if (exact.length || /^\d+:\d+$/.test(filter)) return exact
  return all.filter((w) => (w.app_name + ' ' + w.title).toLowerCase().includes(filter.toLowerCase()))
}

export type ObserveTarget = { label: string; app?: string }
export const appStem = (path: string) => (path.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '').trim().toLowerCase()

export class CuaDesktop {
  view?: View
  // Keys go to whole windows, so a shortcut right after an action may reuse that window without a new Snapshot.
  lastWindow?: State
  showWindow: (target: string, signal?: AbortSignal) => Promise<ShowWindowResult> = showHiddenWindow
  lastLaunchApp?: string

  // Resolves which app a screen read would capture so approval can name it; null means only a window list is returned.
  async observeTarget(tool: string, args: Args, invoke: Invoke, signal?: AbortSignal): Promise<ObserveTarget | null> {
    validate(tool, args)
    if (!reads.has(tool) || !['Snapshot', 'Screenshot', 'WaitFor'].includes(tool)) return null
    if (tool === 'Screenshot' && !args.window) return { label: pick('整个桌面', 'Entire desktop') }
    const filter = String(args.window ?? args.window_name ?? '').trim()
    if (!filter) return null
    const matches = await listWindows(invoke, filter, signal)
    if (matches.length === 1) return { label: matches[0].app_name, app: matches[0].app_name }
    return tool === 'WaitFor' && !matches.length ? { label: quote(filter) } : null
  }

  approval(tool: string, args: Args): string {
    validate(tool, args)
    if (reads.has(tool) || (tool === 'App' && (String(args.mode).startsWith('launch') || args.mode === 'show'))) return ''
    const state = this.view?.state ?? (windowLevel(tool, args) ? this.lastWindow : undefined)
    if (!state) throw noSnapshot()
    const labels = Array.isArray(args.labels)
      ? args.labels.map((x) => (Array.isArray(x) ? x[0] : x))
      : args.label === undefined
        ? []
        : [args.label]
    return JSON.stringify({
      window: key(state),
      app: state.app_name,
      title: state.window_title,
      controls: labels.map((id) => {
        if (!this.view) throw noSnapshot()
        const r = element(this.view, id)
        return [r.role, r.label]
      }),
      foreground: args.foreground === true || tool === 'App'
    })
  }

  async call(tool: string, args: Args, invoke: Invoke, signal?: AbortSignal, foregroundApproved = false, expectApp?: string) {
    validate(tool, args)
    const run = (name: string, params: Args, write = false) => runTool(invoke, name, params, write, signal)
    const windows = (filter = '') => listWindows(invoke, filter, signal)
    const capture = async (win: Target | State, vision: boolean) => {
      const { raw, data } = await run('get_window_state', {
        pid: win.pid,
        window_id: win.window_id,
        tree_format: 'elements',
        include_screenshot: vision,
        // Electron chat windows spend ~300 walked nodes on message history before reaching the composer.
        max_elements: 800
      })
      const state = data as unknown as State
      if (
        !state ||
        key(state) !== key(win) ||
        !Array.isArray(state.elements) ||
        state.app_name !== win.app_name
      )
        throw changed()
      const image = vision && mcpImageParts(raw)[0]?.data
      if (vision && (!image || state.screenshot_occluded || state.screenshot_composited))
        throw new Error('No reliable isolated window screenshot')
      return { raw, state, imageHash: image ? digest(image) : undefined }
    }
    if (tool === 'ControlStatus') {
      if (args.release) {
        this.view = undefined
        this.lastWindow = undefined
      }
      return result(JSON.stringify({ state: 'ready', window: this.view && key(this.view.state) }))
    }
    if (tool === 'Wait') {
      if (!(Number(args.duration) >= 0 && Number(args.duration) <= 30)) throw new Error('Wait must be 0-30 s')
      await delay(Number(args.duration) * 1000, undefined, { signal })
      return result('Done')
    }
    if (tool === 'DisplayInventory') return (await run('get_screen_size', {})).raw
    if (tool === 'Snapshot' || tool === 'Screenshot' || tool === 'WaitFor') {
      this.view = undefined
      if (tool === 'Screenshot' && !args.window) return (await run('get_desktop_state', {})).raw
      const filter = String(args.window ?? args.window_name ?? '').trim()
      const deadline = Date.now() + Math.min(30, Math.max(0, Number(args.timeout ?? 5))) * 1000
      for (;;) {
        const matches = await windows(filter)
        if (filter && matches.length === 1) {
          if (expectApp !== undefined && matches[0].app_name !== expectApp) throw changed()
          const { raw, state, imageHash } = await capture(matches[0], tool === 'Screenshot' || args.use_vision === true)
          const base = randomInt(1000, 2_000_000_000)
          const rows = [...state.elements, ...(state.observations ?? [])].map((r) => {
            const label = r.element_token && r.enabled !== false ? '[#' + (base + r.element_index) + '] ' : ''
            return (
              label +
              r.role +
              ' ' +
              quote(r.label) +
              (r.is_password ? ' [protected]' : r.value ? ' ' + quote(r.value) : '') +
              (r.selected == null ? '' : ' selected=' + r.selected)
            )
          })
          if (tool !== 'WaitFor' || !args.text || rows.some((line) => line.includes(String(args.text)))) {
            this.view = { state, base, imageHash, at: Date.now() }
            this.lastWindow = state
            return result(
              [key(state) + ' ' + quote(state.window_title) + (state.truncated ? ' [truncated]' : ''), ...rows].join('\n'),
              raw
            )
          }
        } else if (tool !== 'WaitFor' || matches.length > 1) {
          return result(
            matches.length
              ? 'Choose window by pid:window_id\n' +
                  matches.map((w) => key(w) + ' ' + quote(w.app_name) + ' ' + quote(w.title)).join('\n')
              : 'No matching window'
          )
        }
        if (Date.now() >= deadline) throw new Error('Window condition timed out')
        await delay(250, undefined, { signal })
      }
    }

    const old = this.view ?? (windowLevel(tool, args) && this.lastWindow ? { state: this.lastWindow, base: Number.NaN, at: 0 } : undefined)
    this.view = undefined
    const deliver = async (name: string, params: Args) => {
      if (!foregroundApproved && (params.delivery_mode === 'foreground' || ['launch_app', 'bring_to_front', 'move_cursor'].includes(name)))
        throw new Error('Foreground control requires approval for this action.')
      const out = await run(name, params, true)
      if (['refused', 'partial', 'suspected_noop'].includes(String(out.data?.effect)))
        throw new Error('Action not confirmed. Observe before retrying.')
      return out
    }
    const send = async (name: string, params: Args) => (await deliver(name, params)).text
    if (tool === 'App' && (args.mode === 'launch' || args.mode === 'launch_executable')) {
      const executable = args.mode === 'launch_executable'
      const name = executable ? args.executable : args.name
      if (typeof name !== 'string' || !name.trim()) throw new Error('Missing application')
      // Launching an app that sits in the tray starts a second instance (QQ opens its account picker), so reopen it instead.
      const reopened = await this.showWindow(appStem(name), signal).catch(() => undefined)
      if (reopened?.shown) {
        this.lastLaunchApp = appStem(name) || undefined
        await delay(400, undefined, { signal })
        return result('Already running: showed its hidden window ' + reopened.shown.pid + ':' + reopened.shown.hwnd + ' ' + quote(reopened.shown.title) + ' without starting another instance. Snapshot it by that pid:window_id.')
      }
      const out = await deliver('launch_app', executable ? { path: name } : { name })
      // Single-instance apps hand off to an existing process, so the returned pid is unreliable; the executable name is not.
      this.lastLaunchApp = appStem(String(out.data?.name ?? '')) || undefined
      return result(out.text)
    }
    if (tool === 'App' && args.mode === 'show') {
      const name = String(args.name ?? '').trim()
      if (!name) throw new Error('Missing application')
      const out = await this.showWindow(name, signal)
      const rows = (list: HiddenWindow[]) => list.map((w) => w.pid + ':' + w.hwnd + ' ' + quote(w.title) + ' ' + w.state).join('\n')
      const hidden = out.others.filter((w) => w.state !== 'visible')
      if (!out.shown) {
        const visible = out.others.filter((w) => w.state === 'visible')
        if (visible.length) return result('Already visible. Snapshot it by pid:window_id:\n' + rows(visible))
        throw new Error('No window found for ' + quote(name) + '. Use the process name (e.g. QQ, cloudmusic), or launch the app if it is not running.')
      }
      if (!/^\d+:\d+$/.test(name)) this.lastLaunchApp = appStem(name) || undefined
      await delay(400, undefined, { signal })
      return result(
        'Shown ' + out.shown.pid + ':' + out.shown.hwnd + ' ' + quote(out.shown.title) + ' without taking focus. Snapshot it by that pid:window_id.' +
          (hidden.length ? '\nIf it is not the main window, show another with name=pid:window_id:\n' + rows(hidden) : '')
      )
    }
    if (!old) throw noSnapshot()
    const win = old.state
    const ids = { pid: win.pid, window_id: win.window_id }
    const target = { kind: 'window', ...ids }
    const delivery_mode = args.foreground === true ? 'foreground' : 'background'
    const input = { target, delivery_mode }
    const fresh = await capture(win, !!args.loc)
    if (identity(win) !== identity(fresh.state)) throw changed()
    this.lastWindow = fresh.state
    const coordinates = (value: unknown) => {
      if (!old.imageHash)
        throw new Error('loc needs a screenshot of this window: call Screenshot with window, or Snapshot with use_vision=true, then use its pixels. Desktop screenshots cannot ground loc.')
      if (Date.now() - old.at > LOC_MAX_AGE_MS) throw new Error('Window screenshot is older than 60 s. Take a fresh one before using loc.')
      if (
        fresh.state.screenshot_width !== win.screenshot_width ||
        fresh.state.screenshot_height !== win.screenshot_height ||
        JSON.stringify(fresh.state.window_bounds) !== JSON.stringify(win.window_bounds)
      )
        throw new Error('Window moved or resized since the screenshot. Take a fresh one before using loc.')
      if (
        !point(value) ||
        value[0] < 0 ||
        value[1] < 0 ||
        value[0] >= (win.screenshot_width ?? 0) ||
        value[1] >= (win.screenshot_height ?? 0)
      )
        throw new Error('loc is outside the window screenshot (' + win.screenshot_width + 'x' + win.screenshot_height + ' px). Use pixels of that image.')
      return { x: value[0], y: value[1] }
    }
    let current: View = { ...old, state: fresh.state }
    // Only the targeted control must be unchanged; other rows may update (players, timers, carousels).
    const targetRow = (label: unknown) => {
      const now = element(current, label)
      if (JSON.stringify(rowIdentity(now)) !== JSON.stringify(rowIdentity(element(old, label)))) throw changed()
      return now
    }
    const at = () => (args.loc ? coordinates(args.loc) : { element_token: targetRow(args.label).element_token })
    const keypress = (keys: string[]) =>
      keys.length === 1 ? send('press_key', { ...input, key: keys[0] }) : send('hotkey', { ...input, keys })
    if (tool === 'App') {
      if (args.name !== key(win)) throw new Error('Use the exact pid:window_id of the observed window')
      if (args.mode === 'switch') return result(await send('bring_to_front', ids))
      if (!point(args.window_loc) || !point(args.window_size)) throw new Error('Missing window bounds')
      return result(
        await send('set_window_frame', {
          ...ids,
          x: args.window_loc[0],
          y: args.window_loc[1],
          width: args.window_size[0],
          height: args.window_size[1]
        })
      )
    }
    if (tool === 'Shortcut')
      return result(
        await keypress(
          String(args.shortcut)
            .split('+')
            .map((k) => k.trim())
        )
      )
    if (tool === 'Scroll')
      return result(
        await send('scroll', {
          ...input,
          ...(args.loc || args.label ? at() : {}),
          direction: args.direction,
          amount: args.wheel_times ?? 1
        })
      )
    if (tool === 'Move') {
      const to = coordinates(args.loc)
      if (!args.drag) return result(await send('move_cursor', { target, ...to }))
      const from = coordinates(args.from_loc)
      return result(
        await send('drag', {
          ...input,
          from_x: from.x,
          from_y: from.y,
          to_x: to.x,
          to_y: to.y,
          duration_ms: Math.round(Number(args.duration ?? 0.4) * 1000)
        })
      )
    }
    if (tool === 'Click') {
      if (![1, 2].includes(Number(args.clicks ?? 1))) throw new Error('Invalid click count')
      return result(await send('click', { ...input, ...at(), button: args.button ?? 'left', count: args.clicks ?? 1 }))
    }
    // Returns a note when the field reads back differently: the write already happened, so retrying would type it twice.
    const set = async (r: Row, value: string, replace: boolean): Promise<string> => {
      if (r.role !== 'Edit' || !r.actions?.includes('set_value'))
        throw new Error(r.actions?.includes('text') ? 'Rich text editor: background typing is unavailable. Retry with foreground:true (asks the user).' : 'Expected a writable plain text field')
      if (!replace && r.value) throw new Error('Field not empty. Use clear=true only to replace it.')
      await send('set_value', { ...ids, element_token: r.element_token, value, delivery_mode: 'background' })
      const after = (await capture(win, false)).state
      const next = after.elements.find((x) => x.element_index === r.element_index)
      // Password fields read back masked, so only their identity can be confirmed.
      current = { ...old, state: after }
      if (!next || JSON.stringify(rowIdentity(next)) !== JSON.stringify(rowIdentity(r)))
        return 'Value sent, but the field moved or changed so it could not be read back. Observe before typing again; do not retype blindly.'
      if (!r.is_password && (next.value ?? '') !== value)
        return 'Value sent; the field now reads ' + quote(next.value) + ' (apps may reformat or autocomplete). Observe before typing again; do not retype blindly.'
      return ''
    }
    if (tool === 'Type') {
      const row = targetRow(args.label)
      if (args.foreground) {
        if (args.clear && row.value) throw new Error('Use a background fill to replace a nonempty field.')
        return result(await send('type_text', { ...input, element_token: row.element_token, text: args.text }))
      }
      const note = await set(row, String(args.text), args.clear === true)
      return result(note || 'Value read back. Verify application state before submitting.')
    }
    if (!Array.isArray(args.labels) || !args.labels.length || args.labels.length > 32)
      throw new Error('Expected 1-32 labels')
    const edits = tool === 'MultiEdit'
    const items = args.labels.map((item) => {
      if (edits && (!Array.isArray(item) || item.length !== 2 || typeof item[1] !== 'string')) throw changed()
      const label = edits ? item[0] : item
      return { label, row: element(old, label), value: edits ? item[1] : '' }
    })
    let completed = 0
    try {
      for (const { label, row, value } of items) {
        const r = element(current, label)
        if (
          identity(current.state) !== identity(win) ||
          JSON.stringify(rowIdentity(r)) !== JSON.stringify(rowIdentity(row)) ||
          row.value !== r.value ||
          row.selected !== r.selected
        )
          throw changed()
        if (edits) {
          const note = await set(r, value, true)
          if (note) throw new Error(note)
        } else {
          await send('click', { ...input, element_token: r.element_token })
          current = { ...old, state: (await capture(win, false)).state }
        }
        completed++
      }
    } catch (e) {
      throw new Error('Stopped after ' + completed + ' actions. Observe before retrying. ' + String(e))
    }
    return result('Sent ' + completed + ' actions. Observe to verify.')
  }
}

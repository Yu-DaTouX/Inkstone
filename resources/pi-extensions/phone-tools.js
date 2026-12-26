import { readFile } from 'node:fs/promises'
import { callHostTool, hostToolsAvailable, toolText } from './host-tool-call.js'
import { loadPiCore, modelSeesImages } from './pi-core.js'

const DEVICE = { type: 'string', description: 'adb serial; only needed when several devices are connected' }
const SETTLE = {
  wait: { type: 'integer', minimum: 0, maximum: 10000, description: 'ms to wait before re-reading the screen (default 800)' },
  quiet: { type: 'boolean', description: 'skip the automatic re-read of the screen' }
}
const SETTLE_NOTE = ' Waits, then returns the refreshed screen elements (refs update).'
const PHONE_DESTRUCTIVE_NOTE = ' This is the user\'s real phone: ask before payments, deletions, sending messages or changing system settings.'

const PHONE_TOOLS = [
  {
    action: 'devices',
    description: 'List the Android phones connected over adb (USB or wireless debugging): serial, state, model.',
    properties: {}
  },
  {
    action: 'ui',
    description: 'Read the current screen of the user\'s Android phone as an element list, one per line: ref type "text" desc= id= (x,y) [actions]. Refs are used by phone_tap and phone_type.',
    properties: { device: DEVICE }
  },
  {
    action: 'screen',
    description: 'Screenshot the phone to a PNG and attach the image directly (also returns its path). phone_tap x/y use full-resolution pixels: if the result says the image was scaled down, multiply by its factor first. Use when the UI tree is empty (games, video).',
    properties: { device: DEVICE }
  },
  {
    action: 'apps',
    description: 'List installed app package names on the phone, optionally filtered by query.',
    properties: { device: DEVICE, query: { type: 'string' } }
  },
  {
    action: 'launch',
    description: `Launch an app by package name.${SETTLE_NOTE}`,
    properties: { device: DEVICE, package: { type: 'string' }, ...SETTLE, wait: { ...SETTLE.wait, description: 'ms to wait before re-reading the screen (default 1500)' } },
    required: ['package']
  },
  {
    action: 'tap',
    description: `Tap on the phone: target by ref (from the latest phone_ui), by text (exact match first, then contains; index picks among matches), or by x/y pixels. hold: long press in ms.${SETTLE_NOTE}${PHONE_DESTRUCTIVE_NOTE}`,
    properties: {
      device: DEVICE, ref: { type: 'string' }, text: { type: 'string' }, index: { type: 'integer', minimum: 1 },
      x: { type: 'number' }, y: { type: 'number' }, hold: { type: 'integer', minimum: 0 }, ...SETTLE
    }
  },
  {
    action: 'swipe',
    description: `Swipe on the phone: direction is the finger movement (up pushes content up, showing what is below), or from/to as "x,y" pixel pairs.${SETTLE_NOTE}`,
    properties: {
      device: DEVICE, direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, from: { type: 'string' }, to: { type: 'string' },
      ms: { type: 'integer', minimum: 50, maximum: 5000 }, ...SETTLE
    }
  },
  {
    action: 'type',
    description: `Type text into the focused field (with ref: tap that field first). ASCII only (adb limit). enter: press Enter afterwards.${SETTLE_NOTE}${PHONE_DESTRUCTIVE_NOTE}`,
    properties: { device: DEVICE, text: { type: 'string' }, ref: { type: 'string' }, enter: { type: 'boolean' }, ...SETTLE },
    required: ['text']
  },
  {
    action: 'key',
    description: `Press a key: back, home, recents, enter, delete, tab, escape, menu, search, power, wake, volume_up, volume_down, up, down, left, right, or KEYCODE_*.${SETTLE_NOTE}${PHONE_DESTRUCTIVE_NOTE}`,
    properties: { device: DEVICE, key: { type: 'string' }, ...SETTLE },
    required: ['key']
  }
]

export function phoneResult(outcome) {
  if (!outcome.ok) return toolText(outcome.cancelled ? 'Phone action cancelled.' : `Phone action failed: ${outcome.error}`, { code: outcome.code }, !outcome.cancelled)
  return toolText(JSON.stringify(outcome.summary ?? {}), { summary: outcome.summary ?? {} })
}

async function attachPhoneScreenshot(result, outcome, signal) {
  const file = outcome?.data?.path ?? outcome?.summary?.path
  if (result.isError || typeof file !== 'string' || !file || signal?.aborted) return
  try {
    const { resizeImage, formatDimensionNote, detectSupportedImageMimeTypeFromFile } = await loadPiCore()
    const mimeType = await detectSupportedImageMimeTypeFromFile(file)
    if (!mimeType) return
    const bytes = await readFile(file, { signal })
    const image = await resizeImage(bytes, mimeType)
    if (!image || signal?.aborted) return
    const summary = { ...(result.details.summary ?? {}) }
    const note = formatDimensionNote(image)
    if (typeof summary.hint === 'string') {
      summary.hint = note
        ? '附图已缩小：图上量到的坐标先乘以下方说明里的倍数，再传给 tap --x/--y'
        : '截图已直接附在结果中；坐标与 tap --x/--y 同一像素系'
    }
    result.details.summary = summary
    result.content[0].text = JSON.stringify(summary) + (note ? `\n${note}` : '')
    result.content.push({ type: 'image', data: image.data, mimeType: image.mimeType })
  } catch {
    // 附图失败时保留原路径结果，模型仍可用 read 兜底查看
  }
}

export function createPhoneTools(call = callHostTool) {
  return PHONE_TOOLS.map(({ action, description, properties, required }) => ({
    name: `phone_${action}`,
    label: `Phone ${action}`,
    description,
    parameters: { type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false },
    exposure: 'deferred',
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const outcome = await call({ command: `phone.${action}`, params: params ?? {}, toolCallId, cwd: ctx?.cwd, signal })
      const result = phoneResult(outcome)
      if (action === 'screen' && modelSeesImages(ctx?.model)) {
        await attachPhoneScreenshot(result, outcome, signal)
      }
      return result
    }
  }))
}

export default function phoneTools(pi) {
  if (!hostToolsAvailable() || typeof pi.registerTool !== 'function') return
  for (const tool of createPhoneTools()) pi.registerTool(tool)
}

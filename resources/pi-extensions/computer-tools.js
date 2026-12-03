import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { callHostTool, hostToolsAvailable, toolText } from './host-tool-call.js'

export const COMPUTER_USE_SERVER = 'windows-mcp'

export function computerUseEnabled(env = process.env) {
  try {
    const dir = env.YAN_DATA_DIR?.trim() || join(homedir(), '.pi', 'agent', 'yan')
    const file = env.YAN_MCP_SERVERS_FILE?.trim() || join(dir, 'mcp-servers.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.servers) ? raw.servers : []
    return list.some((server) => server?.id === COMPUTER_USE_SERVER && server.enabled !== false)
  } catch {
    return false
  }
}

const POINT = { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2, description: '[x, y] desktop px' }
const LABEL = { type: 'integer', description: 'snapshot label' }
const TARGET = { loc: POINT, label: LABEL }
const AREA = {
  display: { type: 'array', items: { type: 'integer' }, description: '0-based display indices (omit for all)' },
  region: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4, description: '[l, t, r, b] desktop px (overrides display)' }
}
const GRID = {
  width_reference_line: { type: 'integer', description: 'vertical grid lines' },
  height_reference_line: { type: 'integer', description: 'horizontal grid lines' }
}

const COMPUTER_TOOLS = [
  {
    action: 'snapshot',
    tool: 'Snapshot',
    description: 'Read Windows desktop UI tree (windows, labeled elements with (x,y), scroll areas). use_vision=true attaches annotated screenshot; use_dom=true reads browser page DOM.',
    properties: {
      use_vision: { type: 'boolean' },
      use_dom: { type: 'boolean' },
      use_annotation: { type: 'boolean', description: 'draw element boxes (default true)' },
      use_ui_tree: { type: 'boolean', description: 'false skips elements' },
      ...AREA,
      ...GRID
    }
  },
  {
    action: 'screenshot',
    tool: 'Screenshot',
    description: 'Save desktop/display/region screenshot without UI tree and return path. Scale coordinates by original/displayed size if downscaled.',
    properties: { ...AREA, use_annotation: { type: 'boolean' }, ...GRID }
  },
  {
    action: 'displays',
    tool: 'DisplayInventory',
    description: 'List displays (index, bounds, work area, resolution, primary, DPI, scale).',
    properties: {}
  },
  {
    action: 'click',
    tool: 'Click',
    description: 'Click loc or label (clicks: 0 hover, 1 single, 2 double).',
    properties: { ...TARGET, button: { type: 'string', enum: ['left', 'right', 'middle'] }, clicks: { type: 'integer', minimum: 0 } }
  },
  {
    action: 'type',
    tool: 'Type',
    description: 'Click loc or label and type text (clear, caret_position, press_enter).',
    properties: {
      text: { type: 'string' },
      ...TARGET,
      clear: { type: 'boolean' },
      caret_position: { type: 'string', enum: ['start', 'idle', 'end'] },
      press_enter: { type: 'boolean' }
    },
    required: ['text']
  },
  {
    action: 'scroll',
    tool: 'Scroll',
    description: 'Scroll at loc, label, or cursor (1 wheel step ~3-5 lines).',
    properties: {
      ...TARGET,
      type: { type: 'string', enum: ['vertical', 'horizontal'] },
      direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
      wheel_times: { type: 'integer', minimum: 1 }
    }
  },
  {
    action: 'move',
    tool: 'Move',
    description: 'Move mouse to loc or label (drag=true drags from cursor or from_loc; duration in s).',
    properties: { ...TARGET, drag: { type: 'boolean' }, from_loc: POINT, duration: { type: 'number', minimum: 0 } }
  },
  {
    action: 'shortcut',
    tool: 'Shortcut',
    description: 'Press key or combo joined by + (e.g. "enter", "ctrl+c", "alt+tab").',
    properties: { shortcut: { type: 'string' } },
    required: ['shortcut']
  },
  {
    action: 'wait',
    tool: 'Wait',
    description: 'Wait duration seconds.',
    properties: { duration: { type: 'integer', minimum: 1 } },
    required: ['duration']
  },
  {
    action: 'wait_for',
    tool: 'WaitFor',
    description: 'Poll internally until a UI condition holds (pass text and/or window_name as needed).',
    properties: {
      condition: { type: 'string', enum: ['text_exists', 'active_window', 'element_exists', 'element_enabled', 'focused_element'] },
      text: { type: 'string' },
      window_name: { type: 'string' },
      timeout: { type: 'number', minimum: 0 },
      interval: { type: 'number', minimum: 0 },
      use_dom: { type: 'boolean' }
    },
    required: ['condition']
  },
  {
    action: 'app',
    tool: 'App',
    description: 'Manage apps: launch (Start menu name), launch_executable (executable/args/cwd), resize (window_loc/window_size), or switch (name).',
    properties: {
      mode: { type: 'string', enum: ['launch', 'launch_executable', 'resize', 'switch'] },
      name: { type: 'string' },
      executable: { type: 'string' },
      args: { type: 'array', items: { type: 'string' } },
      cwd: { type: 'string' },
      window_loc: POINT,
      window_size: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2, description: '[w, h] px' }
    }
  },
  {
    action: 'multi_select',
    tool: 'MultiSelect',
    description: 'Select multiple items by locs or labels (press_ctrl=false clicks sequentially).',
    properties: {
      locs: { type: 'array', items: POINT },
      labels: { type: 'array', items: { type: 'integer' } },
      press_ctrl: { type: 'boolean' }
    }
  },
  {
    action: 'multi_edit',
    tool: 'MultiEdit',
    description: 'Fill multiple fields: locs=[[x, y, text], ...] or labels=[[label, text], ...].',
    properties: {
      locs: { type: 'array', items: { type: 'array', minItems: 3, maxItems: 3 } },
      labels: { type: 'array', items: { type: 'array', minItems: 2, maxItems: 2 } }
    }
  },
  {
    action: 'control',
    tool: 'ControlStatus',
    description: 'Show desktop control (ai/user/ready); release=true hands control back now.',
    properties: { release: { type: 'boolean' } }
  }
]

function unwrapText(text) {
  return text
    .split('\n')
    .map((line) => {
      if (!line.startsWith('["') || !line.endsWith('"]')) return line
      try {
        const parts = JSON.parse(line)
        return Array.isArray(parts) && parts.every((part) => typeof part === 'string') ? parts.join('\n') : line
      } catch {
        return line
      }
    })
    .join('\n')
}

export function computerResult(outcome) {
  if (!outcome.ok) return toolText(outcome.cancelled ? 'Computer action cancelled.' : `Computer action failed: ${outcome.error}`, { code: outcome.code }, !outcome.cancelled)
  const data = outcome.data ?? {}
  const text = typeof data.text === 'string' && data.text ? unwrapText(data.text) : JSON.stringify(outcome.summary ?? {})
  const details = { ...(Array.isArray(data.images) ? { images: data.images } : {}), ...(data.resultFile ? { resultFile: data.resultFile } : {}) }
  return toolText(text, details, data.toolError === true)
}

export function createComputerTools(call = callHostTool) {
  return COMPUTER_TOOLS.map(({ action, tool, description, properties, required }) => ({
    name: `computer_${action}`,
    label: `Computer ${action.replace('_', ' ')}`,
    description,
    parameters: { type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false },
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const request = { server: COMPUTER_USE_SERVER, tool, arguments: params ?? {}, via: `computer_${action}` }
      return computerResult(await call({ command: 'mcp.call', params: request, toolCallId, cwd: ctx?.cwd, signal }))
    }
  }))
}

export default function computerTools(pi) {
  if (process.platform !== 'win32' || !hostToolsAvailable() || typeof pi.registerTool !== 'function' || !computerUseEnabled()) return
  for (const tool of createComputerTools()) pi.registerTool(tool)
}

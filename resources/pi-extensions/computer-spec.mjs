const point = { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 }
const text = { type: 'string' }
const flag = { type: 'boolean' }
const number = { type: 'number', minimum: 0 }
const label = { type: 'integer', description: 'Current window snapshot label' }
const target = { label, loc: { ...point, description: 'Window screenshot pixels [x,y]' } }
const window = { type: 'string', description: 'App/title substring or exact pid:window_id from Snapshot' }
const input = { foreground: { type: 'boolean', description: 'Explicitly activate the window for this action' } }
const choice = (...values) => ({ type: 'string', enum: values })
const tool = (action, tool, description, properties = {}, required = []) => ({
  action,
  tool,
  description,
  properties,
  required
})

export const COMPUTER_TOOLS = [
  tool(
    'snapshot',
    'Snapshot',
    'List windows, then pass window to get its UI tree. Use fresh labels after changes. use_vision adds a window screenshot.',
    { window, use_vision: flag }
  ),
  tool(
    'screenshot',
    'Screenshot',
    'Capture a named window or, if omitted, the primary desktop. Only window images support loc.',
    { window }
  ),
  tool('displays', 'DisplayInventory', 'Read screen size.'),
  tool('click', 'Click', 'Click a label or window loc in background by default.', {
    ...target,
    ...input,
    button: choice('left', 'right', 'middle'),
    clicks: { type: 'integer', minimum: 1, maximum: 2 }
  }),
  tool(
    'type',
    'Type',
    'Fill an edit label. clear=true replaces its value. Nonempty fields require clear=true or explicit foreground typing.',
    { label, text, clear: flag, ...input },
    ['text', 'label']
  ),
  tool(
    'scroll',
    'Scroll',
    'Scroll in the observed window. Chromium/CEF windows ignore background scrolling; off-screen items are already in the snapshot, so act on them by label.',
    { ...target, ...input, direction: choice('up', 'down', 'left', 'right'), wheel_times: { type: 'integer', minimum: 1 } },
    ['direction']
  ),
  tool(
    'move',
    'Move',
    'Move within a window screenshot or drag from from_loc.',
    { loc: point, drag: flag, from_loc: point, duration: number },
    ['loc']
  ),
  tool('shortcut', 'Shortcut', 'Send a key or chord to the observed window, e.g. ctrl+s.', { shortcut: text, ...input }, [
    'shortcut'
  ]),
  tool('wait', 'Wait', 'Wait up to 30 seconds.', { duration: number }, ['duration']),
  tool(
    'wait_for',
    'WaitFor',
    'Wait for window or text to appear, returning a new snapshot.',
    { window_name: window, text, timeout: number },
    ['window_name']
  ),
  tool(
    'app',
    'App',
    'Launch by app name or executable path. show reopens a running app hidden in the tray or minimized, without focus (name = process name like QQ, or pid:window_id). Switch or resize the last observed window by exact pid:window_id.',
    {
      mode: choice('launch', 'launch_executable', 'show', 'switch', 'resize'),
      name: window,
      executable: text,
      window_loc: point,
      window_size: point
    },
    ['mode']
  ),
  tool(
    'multi_select',
    'MultiSelect',
    'Click labels sequentially. Stops on target changes.',
    { labels: { type: 'array', items: label } },
    ['labels']
  ),
  tool(
    'multi_edit',
    'MultiEdit',
    'Replace values by [label,text] pairs. Stops on target changes.',
    { labels: { type: 'array', items: { type: 'array', minItems: 2, maxItems: 2 } } },
    ['labels']
  ),
  tool('control', 'ControlStatus', 'Check or release the current window context.', { release: flag })
]

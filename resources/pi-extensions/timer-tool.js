import { callHostTool, toolText } from './host-tool-call.js'

const TIMER_TOOL = {
  name: 'timer',
  label: 'timer',
  description: [
    'Wake yourself up later in this same session. Use it whenever you would otherwise wait or poll: a release, a quota reset, a long job elsewhere, a check in a few hours.',
    'Set one with `note` plus `after` or `at`, then finish the turn. Waiting costs nothing, and the timer survives closing Inkstone. When it is due you get a message with your note and continue from there.',
    'Never sleep in a terminal or shell to wait. Inkstone already wakes you when its own background terminals and subagents finish, so those need no timer.',
    'With no arguments it lists this session\'s timers; `cancel` removes one.'
  ].join('\n'),
  parameters: {
    type: 'object',
    properties: {
      after: { type: 'string', description: 'Delay from now, e.g. "30m", "4h5m", "2d". 1 minute to 30 days.' },
      at: { type: 'string', description: 'Local time instead of a delay: "14:30" (next occurrence) or "2027-01-02 14:30".' },
      note: { type: 'string', description: 'What to do when it fires and what you need to know by then. Required when setting.' },
      cancel: { type: 'string', description: 'Id of a timer to cancel, e.g. "tm-1a2b3c4d".' }
    },
    additionalProperties: false
  }
}

const HELD = { stopped: 'on hold: the user stopped this session', late: 'on hold: missed by over 12 hours', failed: 'on hold: could not wake the session' }
const line = (timer) => `- ${timer.id}: ${timer.at} (${timer.held ? HELD[timer.held] ?? timer.held : `in ${timer.in}`}) ${timer.note}`

export function timerRequest(params) {
  const { after, at, note, cancel } = params ?? {}
  if (cancel) return { command: 'timer.cancel', params: { id: cancel } }
  if (after || at || note) return { command: 'timer.set', params: { ...(after ? { after } : {}), ...(at ? { at } : {}), ...(note ? { note } : {}) } }
  return { command: 'timer.list', params: {} }
}

export function timerResult(outcome) {
  if (!outcome.ok) return toolText(outcome.error || 'The timer was not changed.', { code: outcome.code }, !outcome.cancelled)
  const summary = outcome.summary ?? {}
  if (summary.kind === 'timer-set') return toolText(`Timer ${summary.id} set for ${summary.at} (in ${summary.in}). Finish this turn now; you will be woken with your note. The user can see it and cancel it.`, summary)
  if (summary.kind === 'timer-cancel') return toolText(`Timer ${summary.id} cancelled.`, summary)
  const timers = Array.isArray(summary.timers) ? summary.timers : []
  return toolText(timers.length ? timers.map(line).join('\n') : 'No timers in this session.', summary)
}

export function createTimerTool(call = callHostTool) {
  return {
    ...TIMER_TOOL,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      return timerResult(await call({ ...timerRequest(params), toolCallId, cwd: ctx?.cwd, signal }))
    }
  }
}

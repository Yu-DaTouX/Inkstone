import { isHostAutomatedMessage } from './host-message.js'

export const ULTRACODE_TYPE = 'yan-ultracode'
export const ULTRACODE_GATE_TYPE = 'yan-ultracode-gate'
export const GATE_LIMIT = 2

const EDIT_TOOLS = new Set(['edit', 'write', 'multi_edit', 'apply_patch'])
const SUBAGENT_START = /\bsubagent\b["'\s,]+start\b([^;&|\n]*)/g
const WORKFLOW_RUN = /\bworkflow\b["'\s,]+run\b([^;&|\n]*)/g
const CODEMODE_EDIT = /\btools\s*\.\s*(?:edit|write|multi_edit|apply_patch)\s*\(/g
const HELP_FLAG = /(?:^|["'`\s,])(?:-h|--help)(?=$|["'`\s,=\\])/
const QUOTED = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g

const KEYWORD = /^\s*\/ultracode(?=$|\s)/i

// 旧版常驻模式留在会话历史里的提醒没有撤销语，常驻模式删除后由 chooseReminder 补发一次
const EXIT = `<yan-reminder>
Ultracode is now off. Go back to normal behaviour: do the work yourself and use subagents or workflows only when the task or the user calls for them.
</yan-reminder>`

const KEYWORD_ONLY = `<yan-reminder>
The user asked for Ultracode on this request (/ultracode): handle it with a workflow script rather than turn by turn. Read \`workflow.md\` in the subagent skill's directory (next to its SKILL.md) for the script API, its limits and the quality patterns. Scout the scope yourself first so the script works from a concrete list, then start it with \`yan workflow run --file <script.js>\`; the host sends you the final answer when it ends, so do not sleep or poll. A request can take several workflows in a row (understand, change, verify). Size the run to the task and use the patterns that fit it. Worktree agents are not merged automatically: review their patches, then merge or discard them. If the request turns out to be trivial, do it directly and say so. In the report, say what was covered and verified and what was not.
</yan-reminder>`

export function isPrimaryRunner(env = process.env) {
  if (env.YAN_RUNNER_KIND === 'fork') return false
  const runner = env.YAN_RUNNER_ID
  return !runner || runner === 'primary' || runner === env.YAN_SESSION_ID
}

export function hasKeyword(text) {
  return typeof text === 'string' && KEYWORD.test(text)
}

export function lastAnnouncement(branch) {
  let turnsSince = 0
  for (let i = (branch?.length ?? 0) - 1; i >= 0; i -= 1) {
    const entry = branch[i]
    if (entry?.type === 'compaction') return { mode: 'off', turnsSince: 0 }
    if (entry?.type === 'message' && entry.message?.role === 'user') turnsSince += 1
    if (entry?.type === 'custom_message' && entry.customType === ULTRACODE_TYPE) {
      const mode = entry.details?.mode
      if (mode === 'on' || mode === 'sparse' || mode === 'off') return { mode, turnsSince }
    }
  }
  return { mode: 'off', turnsSince: 0 }
}

export function chooseReminder({ keyword, last }) {
  const legacyStanding = last.mode === 'on' || last.mode === 'sparse'
  if (legacyStanding) return { mode: 'off', text: keyword ? `${EXIT}\n\n${KEYWORD_ONLY}` : EXIT }
  if (keyword) return { mode: 'keyword', text: KEYWORD_ONLY }
  return undefined
}

const GATE = `<yan-reminder>
Ultracode check: you changed files in this request but no subagent or workflow has reviewed the changes since the last edit. Before you report, start at least one independent read-only reviewer (a subagent, or a review workflow; preferably on a different model) to refute the changes and check for gaps, then act on its findings. If the change is genuinely trivial, say so in one line and finish.
</yan-reminder>`

function messageText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.map((part) => (part?.type === 'text' ? part.text ?? '' : '')).join('') : ''
}

function toolCalls(message) {
  return Array.isArray(message?.content) ? message.content.filter((part) => part?.type === 'toolCall') : []
}

export function requestSlice(branch) {
  const entries = branch ?? []
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const message = entries[i]?.type === 'message' ? entries[i].message : undefined
    if (message?.role === 'user' && !isHostAutomatedMessage(messageText(message))) {
      return { prompt: messageText(message), entries: entries.slice(i + 1) }
    }
  }
  return { prompt: '', entries: [] }
}

export function needsReviewGate(branch, slice = requestSlice(branch)) {
  const { prompt, entries } = slice
  let edited = false
  let reviewed = false
  let gates = 0
  for (const entry of entries) {
    if (entry?.type === 'custom_message' && entry.customType === ULTRACODE_GATE_TYPE) gates += 1
    if (entry?.type !== 'message' || entry.message?.role !== 'assistant') continue
    for (const call of toolCalls(entry.message)) {
      if (EDIT_TOOLS.has(call.name)) {
        edited = true
        reviewed = false
        continue
      }
      const editAt = codemodeEditAt(call)
      const startAt = Math.max(commandAt(call.arguments, SUBAGENT_START), commandAt(call.arguments, WORKFLOW_RUN))
      if (editAt >= 0) {
        edited = true
        reviewed = startAt > editAt
      } else if (startAt >= 0) {
        reviewed = true
      }
    }
  }
  return { prompt, needed: edited && !reviewed && gates < GATE_LIMIT }
}

function codemodeEditAt(call) {
  if (call.name !== 'codemode') return -1
  let at = -1
  for (const match of blankQuoted(String(call.arguments?.code ?? '')).matchAll(CODEMODE_EDIT)) at = match.index
  return at
}

function argumentStrings(value, out = []) {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) {
    if (value.every((item) => typeof item === 'string')) out.push(value.join(' '))
    else for (const item of value) argumentStrings(item, out)
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) argumentStrings(item, out)
  }
  return out
}

function blankQuoted(text) {
  return text.replace(QUOTED, (quoted) => ' '.repeat(quoted.length)).replace(/\\\r?\n/g, (joint) => ' '.repeat(joint.length))
}

function commandCandidates(text) {
  const candidates = [{ text, offset: 0 }]
  for (const match of text.matchAll(QUOTED)) candidates.push({ text: match[0].slice(1, -1), offset: match.index + 1 })
  return candidates
}

function commandAt(args, pattern) {
  let at = -1
  for (const raw of argumentStrings(args)) {
    for (const { text, offset } of commandCandidates(raw)) {
      for (const match of blankQuoted(text).matchAll(pattern)) {
        const options = match[1].replace(/(?:^|\s)#.*$/, '')
        if (!HELP_FLAG.test(options)) at = Math.max(at, offset + match.index)
      }
    }
  }
  return at
}

export default function ultracodeExtension(pi) {
  if (!isPrimaryRunner()) return
  pi.on('before_agent_start', (event, ctx) => {
    if (event?.messageType === 'custom') return
    const reminder = chooseReminder({
      keyword: hasKeyword(event?.prompt),
      last: lastAnnouncement(ctx?.sessionManager?.getBranch?.())
    })
    if (!reminder) return
    return { message: { customType: ULTRACODE_TYPE, content: reminder.text, display: false, details: { mode: reminder.mode } } }
  })
  pi.on('agent_before_settle', (event, ctx) => {
    if (event?.outcome && event.outcome !== 'completed') return
    const slice = requestSlice(ctx?.sessionManager?.getBranch?.())
    if (!hasKeyword(slice.prompt)) return
    if (!needsReviewGate(undefined, slice).needed) return
    pi.sendMessage({ customType: ULTRACODE_GATE_TYPE, content: GATE, display: false }, { deliverAs: 'followUp' })
  })
}

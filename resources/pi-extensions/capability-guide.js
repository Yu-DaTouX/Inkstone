import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { callHostTool, hostToolsAvailable, toolText } from './host-tool-call.js'
import { createTimerTool } from './timer-tool.js'
import { createWebTools } from './web-tools.js'
import { hasPwsh } from './windows-powershell.js'
import { reserveInkstoneSections } from './prompt-sections.js'
import { codemodeWanted } from './codemode-policy.js'
import { computerUseEnabled } from './computer-tools.js'
import { modelSeesImages } from './pi-core.js'

const MARKER = 'Inkstone CLI: run `yan <group> --help` first.'
const CLI_ONLY_WEB_TOOLS = ['web_docs']

export { modelSeesImages }

/** @param {boolean} [tools] @param {{ codemode?: boolean, phoneTools?: boolean, model?: any }} [options] */
export function capabilityGuide(tools = false, { codemode = true, phoneTools = false, model } = {}) {
  const plan = tools ? '`todos` alongside other calls' : '`yan tasks apply` chained with another command'
  return [
    `${MARKER} Read resultFile selectively. Use yan for pages, artifacts and state; attach artifacts instead of pasting paths.`,
    'Embed inline images with `![description](path-or-url)` (local paths or HTTP(S) URLs; optional width `![icon|80](path)` or `![preview|48%](path)`). Avoid duplicating attachments.',
    `For 5+ steps, delegation or requested plans, track steps with ${plan}.`,
    codemode && 'Use direct `write`/`edit` for large files to avoid codemode escaping.',
    '- browser: built-in (`browser run --code -`). User Chrome/Edge/Firefox: `browser connect-user` only after approval.',
    !modelSeesImages(model) && 'This model cannot view images. Use `observe` and `text`, not `screenshot`.',
    '- terminal: visible, interactive or long jobs',
    tools ? '- To continue later (wait, poll, quota reset), set `timer` and end the turn; never sleep in a command.' : '- timer: to continue later (wait, poll, quota reset), `yan timer set` and end the turn; never sleep in a command.',
    '- remote: For `@inkstone-…` / `@ssh:…`, inspect paths (including drive letters) remotely, not locally. Bound remote project: use native read/write/edit/shell. Else match alias (no `@`) in `yan remote ssh` (`ssh -F` for paired hosts); use `yan remote transfer` for files and `yan remote desktop` for remote Windows UI, never local computer tools. Use `yan remote run` for one approved batch across aliases. Report missing or unready targets; keep local destinations local.',
    tools && phoneTools ? '- phone: Android phone (`tool_search` "phone")' : '- phone: Android phone over adb',
    tools ? '- search: library docs (`yan search docs --library <name> --query-text "..."`)' : '- search: web search, page text, library docs',
    '- workflow: batch agents/model() (subagent skill). model: one tool-free call.',
    '- office: read docx/xlsx/pptx/pdf. Before modifying one, copy it to a new backup path unless its current version is committed to Git.',
    '- image, artifact, capabilities, subagent: follow their skills.',
    '- file: recoverable delete. session: search/read history (cite inkstone-session:<id>#<msg>), move/suggest/list/message. operations: results.',
    'Local tasks without a specified method: prefer local tools/scripts, then skills, CLI/API, then MCP.'
  ].filter(Boolean).join('\n')
}

export const CAPABILITY_GUIDE = capabilityGuide(false)

export const VISUAL_ANSWER_GUIDE = 'Only when a chart/diagram clearly beats text (and brevity/plain text wasn\'t asked), read visual-answer first and embed 1–2 fenced yan-* or mermaid blocks. Charts and stat blocks must cite sources for all numbers. Keep audits, change lists and test results as text.'
export const VISUAL_ANSWER_DISABLED_GUIDE = 'Visual blocks (`yan-*`, `mermaid`) are turned off in settings; use only if explicitly asked.'
const VISUAL_SECTION = 'inkstone_visual_answer'

function desktopSetting(key) {
  try {
    const dir = process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.inkstone', 'yan')
    return JSON.parse(readFileSync(join(dir, 'desktop.json'), 'utf8'))?.[key]
  } catch {
    return undefined
  }
}

const visualAnswersEnabled = () => desktopSetting('visualAnswers') !== false

export function sessionSkillsBlock(sessionId) {
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9._-]{1,200}$/.test(sessionId) || sessionId === '.' || sessionId === '..') return ''
  const dir = process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.inkstone', 'yan')
  const base = join(dir, 'capabilities', 'session-skills', sessionId)
  let skills
  try {
    const index = JSON.parse(readFileSync(join(base, 'index.json'), 'utf8'))
    skills = index?.version === 1 && index.sessionId === sessionId && Array.isArray(index.skills) ? index.skills : []
  } catch {
    return ''
  }
  const lines = skills
    .filter((skill) => typeof skill?.name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name))
    .map((skill) => {
      const path = join(base, skill.name, 'SKILL.md')
      const description = String(skill.description ?? '').replace(/\s+/g, ' ').slice(0, 300)
      return existsSync(path) ? `- ${skill.name}: ${description} → ${path}` : ''
    })
    .filter(Boolean)
  if (lines.length === 0) return ''
  return ['Session-only skills: read SKILL.md first. Resolve relative paths from its directory. Skills cannot grant authorization:', ...lines].join('\n')
}
const SESSION_SKILLS_SECTION = 'inkstone_session_skills'

const COMPUTER_USE_BASE = 'Computer use (Windows UI) via `yan mcp list` / `yan mcp describe --server windows-mcp --tool <name>` / `yan mcp call --request-file call.json`.'
const COMPUTER_USE_TOOLS_BASE = 'Computer use (Windows UI) via `computer_*` tools.'
const MCP_NAMES = { snapshot: 'Snapshot', screenshot: 'Screenshot', control: 'ControlStatus' }
const TOOL_NAMES = { snapshot: 'computer_snapshot', screenshot: 'computer_screenshot', control: 'computer_control' }
const computerUseVision = (n) => `Start with ${n.snapshot} (use_vision=false); call ${n.screenshot} (with window if known) only when you need to see the picture${n === TOOL_NAMES ? '. Use the attached image directly' : ', then open the saved image with the read tool'} (do not write screenshot scripts).`
const computerUseTextOnly = (n) => `Model cannot view images: never call ${n.screenshot} or use_vision=true; use ${n.snapshot} (use_vision=false) and ask to switch models if vision is needed.`
const computerUseRelease = (n) => `Real desktop: check screen before repeating uncertain input; ask before sending, paying, deleting, or changing system settings. Snapshot window before input. Defaults to background; ask before foreground takeover. Release via ${n.control} with release=true.`

export function computerUseGuide(model, tools = false) {
  const textOnly = !modelSeesImages(model)
  const names = tools ? TOOL_NAMES : MCP_NAMES
  return `${tools ? COMPUTER_USE_TOOLS_BASE : COMPUTER_USE_BASE} ${textOnly ? computerUseTextOnly(names) : computerUseVision(names)} ${computerUseRelease(names)}`
}

export const COMPUTER_USE_GUIDE = computerUseGuide()
const COMPUTER_USE_SECTION = 'inkstone_computer_use'


const OS_NAMES = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }
export const DATE_UPDATE_TYPE = 'yan-date-update'

/** @param {Date | string} [now] */
export function localDay(now = new Date()) {
  if (typeof now === 'string') return now
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

// Models without mid-conversation system messages get every prompt change folded into the head, so a new Today line
// would drop their whole cached prefix. Pin it to the first message since the last compaction and announce later days
// at the tail.
export function resolveSessionDate(branch, now = new Date()) {
  const today = localDay(now)
  const entries = Array.isArray(branch) ? branch : []
  let start = 0
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]?.type === 'compaction') {
      start = i + 1
      break
    }
  }
  let anchorDay = ''
  let announcedDay = ''
  for (let i = start; i < entries.length; i += 1) {
    const entry = entries[i]
    if (!anchorDay && entry?.type === 'message' && typeof entry.message?.timestamp === 'number') {
      anchorDay = localDay(new Date(entry.message.timestamp))
    }
    if (entry?.type === 'custom_message' && entry.customType === DATE_UPDATE_TYPE && typeof entry.details?.day === 'string') {
      announcedDay = entry.details.day
    }
  }
  if (!anchorDay) anchorDay = today
  const effectiveDay = announcedDay || anchorDay
  const reminder = effectiveDay !== today
    ? {
        customType: DATE_UPDATE_TYPE,
        content: `<yan-reminder>\nLocal date changed: today is now ${today} (local date).\n</yan-reminder>`,
        display: false,
        details: { day: today }
      }
    : undefined
  return { anchorDay, today, reminder }
}

/** @param {Date | string} [now] @param {string} [platform] @param {string} [shell] @param {boolean} [pwsh] @param {{ readOnly?: boolean, includeGlobalAgents?: boolean }} [options] */
export function environmentGuide(now = new Date(), platform = process.platform, shell = process.env.YAN_SHELL, pwsh = platform === 'win32' && hasPwsh(), options = {}) {
  const day = localDay(now)
  const os = OS_NAMES[platform] ?? platform
  if (options.readOnly) return `Today: ${day} (local date). OS: ${os}.`
  const shellLine = platform !== 'win32'
    ? `OS: ${os}.`
    : shell === 'powershell'
      ? 'Windows PowerShell. Use edit/write (Python text writes turn \\n into \\r\\n).'
      : 'Windows Git Bash. Pass C:/ paths (`cygpath -m`) to native programs. Use edit/write (Python text writes turn \\n into \\r\\n).' +
        (pwsh ? ' Prefer `pwsh` for PowerShell 7.' : '')
  return [
    `Today: ${day} (local date).`,
    shellLine + (platform === 'win32' && !pwsh ? ' PowerShell 5.1 reads BOM-less .ps1 with the system code page; for non-ASCII use UTF-8 with BOM or inline -Command.' : ''),
    options.includeGlobalAgents !== false && `Global AGENTS.md (all projects): ${join(process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.inkstone', 'pi-agent'), 'AGENTS.md')}. Only on explicit user request, edit or create it with normal file tools and approvals.`,
    'Each command starts in <cwd>. Use relative paths for workspace files, no initial cd. Use absolute paths for skill files.'
  ].filter(Boolean).join('\n')
}
const ENVIRONMENT_SECTION = 'inkstone_environment'

const TODO_LEGACY_ACTIONS = ['set', 'add', 'complete', 'uncomplete', 'remove', 'clear']
const TODO_EXAMPLE = 'Example: {"items":["Read the code","Fix it","Run tests"]}'

const TODOS_TOOL = {
  name: 'todos',
  label: 'To-dos',
  description: 'Step list the user watches. `items`: write it once, short steps, the first starts; optional `scope` is a one-line heading. `advance`: ticks the current step and starts the next; send it in the same message as the next step\'s calls. Your final reply ticks the last step. Out of order: `done` ticks steps, `start` picks the current one (1-based). Resend `items` only if the plan changes.',
  parameters: {
    type: 'object',
    properties: {
      items: { type: 'array', maxItems: 20, items: { type: 'string' } },
      scope: { type: 'string' },
      advance: { type: 'boolean' },
      done: { type: 'array', items: { type: 'integer', minimum: 1 } },
      start: { type: 'integer', minimum: 1 }
    }
  }
}

const todoItem = (item) => (typeof item === 'string' ? { text: item } : item)

/** 旧会话的历史里还是 action / 对象写法，模型会照着抄，换成宿主认得的旧请求 */
export function prepareTodosArguments(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || args.legacy) return args
  const { action, index, ...given } = args
  // 有的模型会把没用到的参数也填上空值；空的 items 不能当成清空清单
  const rest = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null && value !== false && value !== 0 && !(Array.isArray(value) && !value.length)))
  if (action === 'advance') return { ...rest, advance: true }
  const objects = Array.isArray(rest.items) && rest.items.some((item) => item && typeof item === 'object')
  if (!TODO_LEGACY_ACTIONS.includes(action) && !objects) return rest
  if (action === 'set' && !objects) return rest
  return { legacy: { action: action ?? 'set', ...(rest.items ? { items: rest.items.map(todoItem) } : {}), ...(typeof rest.scope === 'string' ? { scope: rest.scope } : {}), ...(index !== undefined ? { index } : {}) } }
}

function todoDone(todo) {
  return todo?.done === true || todo?.status === 'done'
}

function todoLine(todo, index) {
  const done = todoDone(todo)
  const status = done ? '' : todo?.status === 'running' ? ' (in progress)' : todo?.status === 'blocked' ? ' (blocked)' : ''
  const mark = done ? '[x]' : todo?.status === 'running' ? '[>]' : todo?.status === 'blocked' ? '[!]' : '[ ]'
  return `${mark} ${index + 1}. ${todo?.text ?? ''}${status}`
}

function todoReceipt(todos, skipped) {
  if (!todos.length) return 'To-do list cleared.'
  const current = todos.findIndex((todo) => todo?.status === 'running' && !todoDone(todo))
  const done = todos.filter(todoDone).length
  const head = current >= 0
    ? `Step ${current + 1} of ${todos.length} in progress: ${todos[current].text}`
    : done === todos.length ? `All ${done} steps done.` : `${done} of ${todos.length} steps done, none in progress.`
  return skipped.length ? `${head}${/[.!?。！？]$/.test(head) ? '' : '.'} Not marked done: ${skipped.join(', ')}.` : head
}

export function todosResult(outcome) {
  if (!outcome.ok) {
    const current = Array.isArray(outcome.data?.todos) ? outcome.data.todos : null
    const lines = [outcome.cancelled ? 'To-do update cancelled.' : `To-do update failed: ${outcome.error}`]
    if (current) lines.push(...current.map(todoLine))
    return toolText(lines.join('\n'), { code: outcome.code, ...(current ? { todos: current } : {}) }, !outcome.cancelled)
  }
  const data = outcome.data ?? {}
  const todos = Array.isArray(data.todos) ? data.todos : []
  const skipped = Array.isArray(data.skipped) ? data.skipped : []
  return toolText(todoReceipt(todos, skipped), { action: data.action, revision: data.revision, replayed: data.replayed === true, ...(typeof data.scope === 'string' && data.scope ? { scope: data.scope } : {}), todos })
}

export function createTodosTool(call = callHostTool) {
  return {
    ...TODOS_TOOL,
    prepareArguments: prepareTodosArguments,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const { legacy, items, scope, advance, done, start } = prepareTodosArguments(params) ?? {}
      if (!legacy && !items && !advance && !done && start === undefined) return toolText(`Provide \`items\` (optional \`scope\` heading), \`advance\`, \`done\` or \`start\`. ${TODO_EXAMPLE}`, {}, true)
      const request = legacy ?? { action: 'update', ...(items ? { items } : {}), ...(typeof scope === 'string' ? { scope } : {}), ...(advance ? { advance } : {}), ...(done ? { done } : {}), ...(start !== undefined ? { start } : {}) }
      return todosResult(await call({ command: 'tasks.apply', params: { ...request, operationId: toolCallId }, toolCallId, cwd: ctx?.cwd, signal }))
    }
  }
}

const TODO_REMINDER_TYPE = 'inkstone-todos'

/** 压缩把清单那次调用压掉了、后面又还有没做的，才要重新告诉模型；只剩最后一步时收尾自己会勾 */
export function todosAfterCompaction(branch, keptId) {
  const entries = Array.isArray(branch) ? branch : []
  const last = entries.findLastIndex((entry) => entry?.type === 'message' && entry.message?.role === 'toolResult' && entry.message.toolName === 'todos' && Array.isArray(entry.message.details?.todos))
  if (last < 0) return null
  const todos = entries[last].message.details.todos
  const current = todos.findIndex((todo) => todo?.status === 'running' && !todoDone(todo))
  if (!todos.some((todo, i) => !todoDone(todo) && i !== current)) return null
  const kept = entries.findIndex((entry) => entry?.id === keptId)
  const written = entries.findLastIndex((entry) => entry?.type === 'message' && entry.message?.role === 'assistant' && Array.isArray(entry.message.content) &&
    entry.message.content.some((block) => block?.type === 'toolCall' && block.name === 'todos' && Array.isArray(block.arguments?.items)))
  if (kept >= 0 && written >= kept) return null
  return ['Your `todos` list so far:', ...todos.map(todoLine)].join('\n')
}

const toolNames = (pi, key) => (pi[key]?.() ?? []).map((tool) => (typeof tool === 'string' ? tool : tool?.name))

function deferredToolSearchable(pi, name) {
  return toolNames(pi, 'getActiveTools').includes('tool_search') && toolNames(pi, 'getAllTools').includes(name)
}

export default function capabilityGuideExtension(pi) {
  const tools = hostToolsAvailable() && typeof pi.registerTool === 'function'
  if (tools) {
    pi.registerTool(createTodosTool())
    pi.registerTool(createTimerTool())
    for (const tool of createWebTools()) if (!CLI_ONLY_WEB_TOOLS.includes(tool.name)) pi.registerTool(tool)
  }
  if (tools) {
    pi.on('session_compact', (event, ctx) => {
      let branch
      try {
        branch = ctx?.sessionManager?.getBranch?.()
      } catch {
      }
      const content = todosAfterCompaction(branch, event?.compactionEntry?.firstKeptEntryId)
      if (content) pi.sendMessage({ customType: TODO_REMINDER_TYPE, content, display: false }, { triggerTurn: false })
    })
  }
  pi.on('before_agent_start', (event, ctx) => {
    const guideText = capabilityGuide(tools, { codemode: codemodeWanted(ctx?.model), phoneTools: tools && deferredToolSearchable(pi, 'phone_ui'), model: ctx?.model })
    const visual = visualAnswersEnabled()
    let sessionSkills = ''
    try {
      sessionSkills = sessionSkillsBlock(ctx?.sessionManager?.getSessionId?.())
    } catch {
    }
    const computerUse = computerUseEnabled() ? computerUseGuide(ctx?.model, tools && toolNames(pi, 'getActiveTools').includes('computer_snapshot')) : ''
    const sections = event?.systemPromptOptions?.sections
    const visualNote = visual ? VISUAL_ANSWER_GUIDE : VISUAL_ANSWER_DISABLED_GUIDE
    let branch
    try {
      branch = ctx?.sessionManager?.getBranch?.()
    } catch {
    }
    const { anchorDay, reminder } = resolveSessionDate(branch)
    const envGuide = environmentGuide(anchorDay)
    const dateMessage = reminder ? { message: reminder } : undefined
    if (sections && typeof sections === 'object') {
      reserveInkstoneSections(sections)
      sections.inkstone_capabilities = guideText
      sections[COMPUTER_USE_SECTION] = computerUse
      sections[VISUAL_SECTION] = visualNote
      sections[SESSION_SKILLS_SECTION] = sessionSkills
      sections[ENVIRONMENT_SECTION] = envGuide
      return dateMessage
    }
    const base = String(event?.systemPrompt ?? '')
    if (base.includes(MARKER)) return dateMessage
    const guide = [guideText, computerUse, visualNote, sessionSkills, envGuide].filter(Boolean).join('\n\n')
    return { systemPrompt: base ? `${base}\n\n${guide}` : guide, ...(dateMessage ?? {}) }
  })
}

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { registerWriteLineEndings } from './write-line-endings.js'
import { callHostTool, hostToolsAvailable, toolText } from './host-tool-call.js'
import { createWebTools } from './web-tools.js'
import { hasPwsh } from './windows-powershell.js'
import { reserveInkstoneSections } from './prompt-sections.js'
import { codemodeWanted } from './codemode-policy.js'
import { computerUseEnabled } from './computer-tools.js'

const PLAN_WITH_CLI = '- For 3+ distinct steps, subagents, or a requested plan: track steps with `yan tasks apply`, chained into another command rather than a separate turn.'
const PLAN_WITH_TOOL = '- For 3+ distinct steps, subagents, or a requested plan: track steps with `todos`, sent alongside other tool calls rather than in a separate turn.'
const CODEMODE_WRITES = '- When direct tools are available, use `write`/`edit` directly for large file content to avoid escaping issues in codemode scripts.'
const PHONE_GROUP = '- phone: Android phone over adb'
const PHONE_TOOL_GROUP = '- phone: Android phone (`tool_search` "phone")'
const SEARCH_GROUP = '- search: web search, page text, library docs'
const SEARCH_DOCS_GROUP = '- search: library docs (`yan search docs --library <name> --query-text "..."`)'
const CLI_ONLY_GROUPS = [
  '- question: ask the user one focused question',
  '- tasks: user to-do panel (skip for 1-2 steps)'
]
const CLI_ONLY_WEB_TOOLS = ['web_docs']
const BROWSER_BASE = '- browser: built-in browser (`browser run --code -` for multi-step scripts; `browser connect-user` for the user\'s Chrome/Edge/Firefox after approval)'
const BROWSER_GROUP = BROWSER_BASE
const BROWSER_TEXT_ONLY_GROUP = `${BROWSER_BASE}; this model cannot view images, so use \`observe\` and \`text\`, not \`screenshot\``

export function modelSeesImages(model) {
  return !(Array.isArray(model?.input) && !model.input.includes('image'))
}

const GUIDE_LINES = [
  'Capabilities beyond your tools come through the `yan` CLI (on PATH); run `yan <group> --help` first. Results give a summary and `resultFile` (read only what you need). Use `yan` for Inkstone pages, artifacts, and state; attach artifacts instead of pasting paths.',
  PLAN_WITH_CLI,
  CODEMODE_WRITES,
  '',
  'Groups:',
  BROWSER_GROUP,
  '- terminal: user-visible terminal for watched, long-running, or interactive commands',
  PHONE_GROUP,
  SEARCH_GROUP,
  '- subagent: delegate to other agents (read skill subagent)',
  '- workflow: batch subagents or `model()` calls in a script (see workflow.md in skill subagent)',
  '- model: one tool-less model call (translate, rewrite, second opinion)',
  '- office: Word, Excel, PowerPoint, PDF (read skill office before editing)',
  '- image / artifact: generate images; attach a file to this reply',
  '- file / session / operations: recoverable delete; move session or suggest a new session for unrelated tasks; look up operation results',
  '- capabilities: discover or install/remove skills, MCP servers, and plugins (read skill capabilities)',
  ...CLI_ONLY_GROUPS,
  '- More: `yan --help`',
  '',
  'Prefer: local tools/scripts → skill → publisher CLI/API → MCP.'
]

export function capabilityGuide(tools = false, { codemode = true, phoneTools = false, model } = {}) {
  const textOnly = !modelSeesImages(model)
  return GUIDE_LINES
    .filter((line) => (codemode || line !== CODEMODE_WRITES) && (!tools || !CLI_ONLY_GROUPS.includes(line)))
    .map((line) => (line === BROWSER_GROUP && textOnly ? BROWSER_TEXT_ONLY_GROUP : line))
    .map((line) => (!tools ? line : line === PLAN_WITH_CLI ? PLAN_WITH_TOOL : line === SEARCH_GROUP ? SEARCH_DOCS_GROUP : line === PHONE_GROUP && phoneTools ? PHONE_TOOL_GROUP : line))
    .join('\n')
}

export const CAPABILITY_GUIDE = capabilityGuide(false)

export const VISUAL_ANSWER_GUIDE = [
  'When a visual explains better than prose (trends, comparisons, flows), embed a fenced block (`yan-chart`, `yan-stats`, `yan-cards`, `yan-record`, `yan-flow`, `yan-steps`, `yan-widget`, or `mermaid`; not XML) even unasked, and do not restate it. Read skill visual-answer first; keep change lists and test results as text.',
  'Charts and stat blocks must cite their source and use only sourced numbers; at most 1–2 blocks per reply.'
].join('\n')
export const VISUAL_ANSWER_DISABLED_GUIDE = 'Visual blocks (`yan-*`, `mermaid`) are turned off in settings; use only if explicitly asked.'
const VISUAL_SECTION = 'inkstone_visual_answer'

function desktopSetting(key) {
  try {
    const dir = process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.pi', 'agent', 'yan')
    return JSON.parse(readFileSync(join(dir, 'desktop.json'), 'utf8'))?.[key]
  } catch {
    return undefined
  }
}

const visualAnswersEnabled = () => desktopSetting('visualAnswers') !== false

export function sessionSkillsBlock(sessionId) {
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9._-]{1,200}$/.test(sessionId) || sessionId === '.' || sessionId === '..') return ''
  const dir = process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.pi', 'agent', 'yan')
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
  return ['Skills added for this session only (use them like other skills: read the SKILL.md first, resolve relative paths against its directory):', ...lines].join('\n')
}
const SESSION_SKILLS_SECTION = 'inkstone_session_skills'

const COMPUTER_USE_BASE = 'Computer use (Windows UI) via `yan mcp list` / `yan mcp describe --server windows-mcp --tool <name>` / `yan mcp call --request-file call.json`.'
const COMPUTER_USE_TOOLS_BASE = 'Computer use (Windows UI) via `computer_*` tools.'
const MCP_NAMES = { snapshot: 'Snapshot', screenshot: 'Screenshot', control: 'ControlStatus' }
const TOOL_NAMES = { snapshot: 'computer_snapshot', screenshot: 'computer_screenshot', control: 'computer_control' }
const computerUseVision = (n) => `Observe with ${n.snapshot} (use_vision=false) first; call ${n.screenshot} (with region if known) only when you need to see the picture, then open the saved image with the read tool (do not write screenshot scripts).`
const computerUseTextOnly = (n) => `This model cannot view images: never call ${n.screenshot} or use_vision=true; observe with ${n.snapshot} (use_vision=false) and ask the user to switch models if vision is required.`
const computerUseRelease = (n) => `This is the user's real desktop: check the screen before repeating uncertain input, and ask before sending, paying, deleting, or changing system settings. Control returns on turn end, approval/question, 15 s idle, or ${n.control} with release=true.`

export function computerUseGuide(model, tools = false) {
  const textOnly = !modelSeesImages(model)
  const names = tools ? TOOL_NAMES : MCP_NAMES
  return `${tools ? COMPUTER_USE_TOOLS_BASE : COMPUTER_USE_BASE} ${textOnly ? computerUseTextOnly(names) : computerUseVision(names)} ${computerUseRelease(names)}`
}

export const COMPUTER_USE_GUIDE = computerUseGuide()
const COMPUTER_USE_SECTION = 'inkstone_computer_use'


const OS_NAMES = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }

export function environmentGuide(now = new Date(), platform = process.platform, shell = process.env.YAN_SHELL, pwsh = platform === 'win32' && hasPwsh(), options = {}) {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const os = OS_NAMES[platform] ?? platform
  if (options.readOnly) return `Today: ${day} (local date). OS: ${os}.`
  const shellLine = platform !== 'win32'
    ? `OS: ${os}.`
    : shell === 'powershell'
      ? 'OS: Windows (PowerShell). Edit files with edit/write (Python text writes turn \\n into \\r\\n).'
      : 'OS: Windows (Git Bash, not PowerShell). Pass C:/... paths (via `cygpath -m`) to Windows programs like node/python. Edit files with edit/write (Python text writes turn \\n into \\r\\n).' +
        (pwsh ? ' Use `pwsh` for PowerShell 7 (`powershell` 5.1 is blocked).' : '')
  return [
    `Today: ${day} (local date).`,
    shellLine + (platform === 'win32' && !pwsh ? ' PowerShell 5.1 reads BOM-less .ps1 with the system code page; for non-ASCII use UTF-8 with BOM or inline -Command.' : ''),
    'Commands start in <cwd> and `cd` does not persist; use relative paths and do not prefix commands with a cd into it.'
  ].join('\n')
}
const ENVIRONMENT_SECTION = 'inkstone_environment'

const TODO_ACTIONS = ['set', 'add', 'complete', 'uncomplete', 'remove', 'clear']
const TODO_TITLE_LIMIT = 80
const TODO_EXAMPLE = 'Example (replaces the list): {"items":[{"text":"A"}]}'

const TODOS_TOOL = {
  name: 'todos',
  label: 'To-dos',
  description: `Update the user's to-do panel. action: "set" (default with items) replaces, "add" appends, "complete"/"uncomplete"/"remove" take 1-based index, "clear" empties. status: pending/running/done/blocked (done: true = "done"). text: <= ${TODO_TITLE_LIMIT} characters.`,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: TODO_ACTIONS },
      items: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            done: { type: 'boolean' },
            status: { type: 'string', enum: ['pending', 'running', 'done', 'blocked'] }
          },
          required: ['text']
        }
      },
      index: { type: 'integer', minimum: 1 }
    },
  }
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

export function todosResult(outcome) {
  if (!outcome.ok) {
    const current = Array.isArray(outcome.data?.todos) ? outcome.data.todos : null
    const lines = [outcome.cancelled ? 'To-do update cancelled.' : `To-do update failed: ${outcome.error}`]
    if (current) lines.push(...current.map(todoLine))
    return toolText(lines.join('\n'), { code: outcome.code, ...(current ? { todos: current } : {}) }, !outcome.cancelled)
  }
  const data = outcome.data ?? {}
  const todos = Array.isArray(data.todos) ? data.todos : []
  const done = todos.filter(todoDone).length
  const lines = [`To-dos (${done}/${todos.length} done):`, ...todos.map(todoLine)]
  return toolText(lines.join('\n'), { action: data.action, revision: data.revision, replayed: data.replayed === true, todos })
}

export function createTodosTool(call = callHostTool) {
  return {
    ...TODOS_TOOL,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const input = params ?? {}
      const action = input.action ?? (input.items?.length ? 'set' : undefined)
      if (action === undefined) return toolText(`Provide an action (${TODO_ACTIONS.join(', ')}) or a nonempty items array. ${TODO_EXAMPLE}`, {}, true)
      const tooLong = input.items?.findIndex((item) => [...item.text].length > TODO_TITLE_LIMIT) ?? -1
      if (tooLong !== -1) return toolText(`Shorten items[${tooLong}].text to at most ${TODO_TITLE_LIMIT} characters. ${TODO_EXAMPLE}`, {}, true)
      const request = { action, ...(input.items !== undefined ? { items: input.items } : {}), ...(input.index !== undefined ? { index: input.index } : {}), operationId: toolCallId }
      return todosResult(await call({ command: 'tasks.apply', params: request, toolCallId, cwd: ctx?.cwd, signal }))
    }
  }
}

const toolNames = (pi, key) => (pi[key]?.() ?? []).map((tool) => (typeof tool === 'string' ? tool : tool?.name))

function deferredToolSearchable(pi, name) {
  return toolNames(pi, 'getActiveTools').includes('tool_search') && toolNames(pi, 'getAllTools').includes(name)
}

const MARKER = 'Capabilities beyond your tools come through the `yan` CLI'

export default function capabilityGuideExtension(pi) {
  const tools = hostToolsAvailable() && typeof pi.registerTool === 'function'
  if (tools) {
    pi.registerTool(createTodosTool())
    for (const tool of createWebTools()) if (!CLI_ONLY_WEB_TOOLS.includes(tool.name)) pi.registerTool(tool)
  }
  registerWriteLineEndings(pi)
  pi.on('before_agent_start', (event, ctx) => {
    const base = String(event?.systemPrompt ?? '')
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
    if (sections && typeof sections === 'object') {
      reserveInkstoneSections(sections)
      sections.inkstone_capabilities = guideText
      sections[COMPUTER_USE_SECTION] = computerUse
      sections[VISUAL_SECTION] = visualNote
      sections[SESSION_SKILLS_SECTION] = sessionSkills
      sections[ENVIRONMENT_SECTION] = environmentGuide()
      return
    }
    if (base.includes(MARKER)) return
    const guide = [guideText, computerUse, visualNote, sessionSkills, environmentGuide()].filter(Boolean).join('\n\n')
    return { systemPrompt: base ? `${base}\n\n${guide}` : guide }
  })
}

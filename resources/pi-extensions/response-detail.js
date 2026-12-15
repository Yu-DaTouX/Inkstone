import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function settingsFile() {
  const dir = process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.inkstone', 'yan')
  return join(dir, 'desktop.json')
}

function responseDetail() {
  try {
    const j = JSON.parse(readFileSync(settingsFile(), 'utf8'))
    const v = j?.responseDetail
    return v === 'brief' || v === 'detailed' ? v : 'standard'
  } catch {
    return 'standard'
  }
}

// pi's rules always say "Be concise in your responses", so a level that does not
// override it by name reads as a tie and the model keeps its default length.
const SCOPE = 'This changes only how much you write; keep task scope and tool calls unchanged. Always include errors, blockers and decisions the user must make.'
const BRIEF = [
  'Response detail: BRIEF (user setting). It overrides general guidance on reply length.',
  'Unless the user asks for more, lead with the result and stop: one to three sentences, or a few short bullets for multi-part results. Leave out background, reasoning steps, alternatives and examples. Keep code, commands and paths the user needs to act.',
  SCOPE
].join('\n')
const DETAILED = [
  'Response detail: DETAILED (user setting). It overrides "Be concise" and other general guidance on reply length.',
  'Unless the user asks for less, give the result first, then explain why it works, the key steps, relevant trade-offs or alternatives, a short example when it helps, and limits or caveats. Use ### headings or lists for multi-part answers. Add depth from evidence already gathered, not recaps or filler.',
  SCOPE
].join('\n')

export default function responseDetailExtension(pi) {
  // The setting shapes replies to the user; a subagent reports to the main agent instead.
  if (process.env.YAN_RUNNER_KIND === 'subagent') return
  pi.on('before_agent_start', (event) => {
    const mode = responseDetail()
    if (mode === 'standard') return
    const extra = mode === 'brief' ? BRIEF : DETAILED
    const sections = event?.systemPromptOptions?.sections
    if (sections && typeof sections === 'object') {
      sections.inkstone_response_detail = extra
      return
    }
    const base = String(event?.systemPrompt ?? '')
    return { systemPrompt: base ? `${base}\n\n${extra}` : extra }
  })
}

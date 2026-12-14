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

const SCOPE = 'Keep task scope and tool calls unchanged. Include errors, blockers and user decisions.'
const BRIEF = `BRIEF: Keep the main result, bold points and essential evidence. ${SCOPE}`
const DETAILED = `DETAILED: Unless the user asks for brevity, follow the result with *supporting detail* on trade-offs, key steps, useful examples and limits from evidence already gathered. ${SCOPE}`

export default function responseDetailExtension(pi) {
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

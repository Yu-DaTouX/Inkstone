import { addPromptRules } from './prompt-sections.js'

export const LANGUAGE_RULE = "For replies, progress, questions, labels and command descriptions use the project language (AGENTS.md/CLAUDE.md) or, if unset, the user's latest own prose. Ignore notices, summaries, attachments and tool/assistant text for language. Honor requested output languages. Preserve names, code, commands, paths, identifiers and quotes."

export default function languageExtension(pi) {
  pi.on('before_agent_start', (event) => {
    if (addPromptRules(event?.systemPromptOptions, LANGUAGE_RULE)) return
    const sections = event?.systemPromptOptions?.sections
    if (sections && typeof sections === 'object') {
      sections.inkstone_language = LANGUAGE_RULE
      return
    }
    const base = String(event?.systemPrompt ?? '')
    return { systemPrompt: base ? `${base}\n\n${LANGUAGE_RULE}` : LANGUAGE_RULE }
  })
}

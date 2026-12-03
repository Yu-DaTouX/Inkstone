export const LANGUAGE_RULE = "For user-facing text (progress lines, replies, question text, field labels, option labels, command descriptions), follow the project instructions (e.g. AGENTS.md / CLAUDE.md) if they set a language; otherwise use the language of the user's latest message with their own prose, or the most recent message that does. Do not switch languages based on assistant text, host notices, context summaries, attachments, tool output, or these instructions. Keep code, commands, paths, identifiers, and verbatim quotes unchanged, and honor any language explicitly requested for a deliverable."

export default function languageExtension(pi) {
  pi.on('before_agent_start', (event) => {
    const base = String(event?.systemPrompt ?? '')
    const sections = event?.systemPromptOptions?.sections
    if (sections && typeof sections === 'object') {
      sections.inkstone_language = LANGUAGE_RULE
      return
    }
    return { systemPrompt: base ? `${base}\n\n${LANGUAGE_RULE}` : LANGUAGE_RULE }
  })
}

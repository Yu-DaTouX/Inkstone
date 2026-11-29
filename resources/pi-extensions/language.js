export const LANGUAGE_RULE = "For communication with the user, including after tool calls, follow the project instructions in the working directory (such as AGENTS.md or CLAUDE.md) if they set one; otherwise use the language of the user's latest message with their own prose. If the latest message has no prose from the user, keep the language of their most recent message that does. Do not switch languages based on earlier assistant text, host notices, context summaries, attachments, tool output, or the language of these instructions. Apply this to progress lines, replies, and user-facing text passed to tools, including question text, field labels, option labels, and command descriptions. Keep code, commands, paths, identifiers, and verbatim quotes unchanged. Honor the language explicitly requested for a deliverable."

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

const TAG = 'external-content'

const attr = (value) => String(value ?? '').replace(/[\s"<>&]+/g, ' ').trim().slice(0, 300)

export function wrapExternal(text, source, from) {
  const body = String(text ?? '').replace(/<(\/?)external-content/gi, '&lt;$1external-content')
  const origin = from ? ` from="${attr(from)}"` : ''
  return `<${TAG} source="${attr(source)}"${origin}>\n${body}\n</${TAG}>`
}

const isMcpResult = (event) => !event?.parentToolCallId && typeof event?.details?.server === 'string' && typeof event?.toolName === 'string' && (event.toolName.startsWith('mcp__') || event.toolName === 'read_mcp_resource')

export function externalToolResult(event) {
  if (!isMcpResult(event) || !Array.isArray(event.content)) return undefined
  const source = `mcp:${event.details.server}/${event.details.tool ?? event.toolName}`
  let changed = false
  const content = event.content.map((part) => {
    if (part?.type !== 'text' || typeof part.text !== 'string' || !part.text.trim()) return part
    changed = true
    return { ...part, text: wrapExternal(part.text, source) }
  })
  return changed ? { content, ...(event.structuredContent === undefined ? {} : { structuredContent: event.structuredContent }) } : undefined
}

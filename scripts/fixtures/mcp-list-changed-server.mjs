import { Server } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'

const tool = (name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })
let grown = 0
let listed = 0
const mode = process.argv[2]

const server = new Server({ name: 'yan-list-changed-fixture', version: '1.0.0' }, { capabilities: { tools: { listChanged: true } } })
server.setRequestHandler('tools/list', async ({ params }) => {
  if (mode === '--repeating-cursor') return { tools: [tool('looped')], nextCursor: 'same' }
  if (mode === '--results') {
    const checked = { ...tool('checked'), outputSchema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] } }
    return params?.cursor ? { tools: [tool('large')] } : { tools: [checked], nextCursor: 'next' }
  }
  if (mode === '--changes-on-every-list') {
    await server.sendToolListChanged()
    return { tools: [tool('never-stable')] }
  }
  if (mode === '--changes-during-pagination' || mode === '--invalidated-cursor') {
    if (params?.cursor === 'old-page') {
      listed++
      await server.sendToolListChanged()
      if (mode === '--invalidated-cursor') throw new Error('invalidated cursor')
      return { tools: [tool('old-tail')], nextCursor: 'old-page' }
    }
    if (!listed) return { tools: [tool('old-head')], nextCursor: 'old-page' }
    return { tools: [tool('new-head'), tool('new-tail')] }
  }
  return { tools: [
    ...(grown < 3 ? [tool('note')] : []),
    ...(grown < 3 ? [tool('grow')] : [{ ...tool('grow'), description: 'updated grow', inputSchema: { type: 'object', properties: { updated: { type: 'boolean' } } } }]),
    ...Array.from({ length: grown }, (_, index) => tool(`late${index + 1}`))
  ] }
})
server.setRequestHandler('tools/call', async (request) => {
  if (request.params.name === 'large') return { content: [{ type: 'image', mimeType: 'image/png', data: 'A'.repeat(12 * 1024 * 1024) }] }
  if (request.params.name === 'checked') return { content: [], structuredContent: { n: request.params.arguments?.n } }
  if (request.params.name === 'grow') {
    grown += 1
    setTimeout(() => { void server.sendToolListChanged().catch(() => undefined) }, 20)
    return { content: [{ type: 'text', text: `grown:${grown}` }] }
  }
  return { content: [{ type: 'text', text: 'note' }] }
})
await server.connect(new StdioServerTransport())

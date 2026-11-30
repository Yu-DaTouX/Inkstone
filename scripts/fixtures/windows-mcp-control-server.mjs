import { appendFileSync } from 'node:fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const MARKER = process.env.WINDOWS_MCP_FIXTURE_LOG ?? ''
const FAIL_RELEASE = process.env.WINDOWS_MCP_FIXTURE_FAIL_RELEASE === '1'
const HANG_RELEASE = process.env.WINDOWS_MCP_FIXTURE_HANG_RELEASE === '1'
const HANDOFF = process.env.WINDOWS_MCP_FIXTURE_HANDOFF
const DESKTOP = 'Visible Displays: 0:Fixture (0,0,1920,1080)\nActive Desktop:\nName\nDesktop 1\n\nAll Desktops:\nDesktop 1'
let statuses = 0
let images = 0
let snapshots = 0
let focusReads = 0
const TOOLS = ['Snapshot', 'Screenshot', 'Wait', 'WaitFor', 'Click', 'Type', 'Shortcut', 'App', 'ControlStatus']

const server = new Server({ name: 'windows-mcp-control-fixture', version: '1.0.0' }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map((name) => ({ name, inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: ['Snapshot', 'Screenshot', 'Wait', 'WaitFor'].includes(name) } }))
}))
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = String(request.params?.name ?? '')
  const args = request.params?.arguments ?? {}
  if (MARKER) appendFileSync(MARKER, `${name} ${JSON.stringify(args)}\n`)
  if (typeof args.delay_ms === 'number') await new Promise((resolve) => setTimeout(resolve, args.delay_ms))
  if (name === 'ControlStatus' && args.release && HANG_RELEASE) await new Promise(() => {})
  if (name === 'ControlStatus' && args.release && FAIL_RELEASE) return { isError: true, content: [{ type: 'text', text: 'release failed' }] }
  if (name === 'ControlStatus' && !args.release) {
    const state = HANDOFF === 'busy' || (HANDOFF === 'wait' && statuses++ === 0) ? 'user' : 'ready'
    return { content: [{ type: 'text', text: JSON.stringify({ state, enabled: true, wait_seconds: 0.01 }) }] }
  }
  if (name === 'Screenshot') {
    const data = HANDOFF === 'changed' && images++ > 0 ? 'Yg==' : 'YQ=='
    return { content: [{ type: 'text', text: DESKTOP }, { type: 'image', mimeType: 'image/png', data }] }
  }
  if (name === 'WaitFor' && args.condition === 'focused_element') {
    const focus = HANDOFF === 'changed-focus' && focusReads++ > 0 ? 'Different field' : 'Original field'
    return { content: [{ type: 'text', text: `WaitFor condition 'focused_element' satisfied after 0.01s and 1 attempt(s): focused element matched '${focus}'.` }] }
  }
  if (name === 'Snapshot') {
    const label = HANDOFF === 'changed-label' && snapshots++ > 0 ? 'Different' : 'Target'
    return { content: [{ type: 'text', text: 'ok:Snapshot' }, { type: 'text', text: `${DESKTOP}\n\nFocused Window:\nName Handle\nTarget 123\n\nOpened Windows:\nNone\n\nUI Tree:\ndesktop\n└── [#0] (40,50) Button ${label}` }] }
  }
  return { content: [{ type: 'text', text: `ok:${name}` }] }
})
await server.connect(new StdioServerTransport())

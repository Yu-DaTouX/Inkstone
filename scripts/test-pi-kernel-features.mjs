import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundledPiRuntimeForTest } from './lib/pi-runtime-location.mjs'

// Features that moved from Inkstone's extensions into the pi fork: the context breakdown in get_session_stats,
// the closest-text hint on a failed edit, and write keeping a CRLF file's line endings.
const runtime = bundledPiRuntimeForTest('pi 内核迁入功能')
if (!runtime) process.exit(0)

const root = await mkdtemp(join(tmpdir(), 'inkstone-kernel-features-'))
const piDir = join(root, 'pi')
await mkdir(piDir)
await writeFile(join(root, 'AGENTS.md'), '# Fixture project rules\nUse tabs.\n')
await writeFile(join(root, 'crlf.txt'), 'old\r\nlines\r\n')
await writeFile(join(root, 'code.ts'), 'function greet(name: string) {\n  const text = "hello " + name;\n  return text;\n}\n')

const calls = [
  { name: 'write', arguments: { path: 'crlf.txt', content: 'new\nlines\n' } },
  { name: 'edit', arguments: { path: 'code.ts', edits: [{ oldText: '  const text = "hi " + name;\n  return text;', newText: 'x' }] } }
]
const requests = []
const server = createServer((req, res) => {
  let body = ''
  req.on('data', (part) => { body += part })
  req.on('end', () => {
    requests.push(JSON.parse(body))
    const chunk = (delta, finish_reason = null) => ({ id: 'fixture', object: 'chat.completion.chunk', created: 0, model: 'kernel', choices: [{ index: 0, delta, finish_reason }] })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const call = calls[requests.length - 1]
    if (call) {
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call-${requests.length}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] }))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`)
    } else {
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: 'done' }))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`)
    }
    res.end('data: [DONE]\n\n')
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
await writeFile(join(piDir, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-completions', apiKey: 'fixture-only', models: [{ id: 'kernel', name: 'Kernel fixture', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 2048 }] } } }))
await writeFile(join(piDir, 'settings.json'), JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'kernel' }))

const frames = []
const pending = new Map()
let stderr = ''
let sequence = 0
const child = spawn(process.execPath, [join(runtime, 'dist', 'bundle', 'cli.js'), '--mode', 'rpc', '--provider', 'fixture', '--model', 'kernel', '--no-extensions', '--no-skills', '--session-dir', join(root, 'sessions')], { cwd: root, env: { ...process.env, PI_CODING_AGENT_DIR: piDir, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: 'pipe' })
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (part) => {
  buffer += part
  let end
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    if (!line.trim()) continue
    const frame = JSON.parse(line)
    frames.push(frame)
    if (frame.type === 'response') { pending.get(String(frame.id))?.(frame); pending.delete(String(frame.id)) }
  }
})
child.stderr.on('data', (part) => { stderr += part })

function command(type, params = {}) {
  const id = String(++sequence)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${type} timed out\n${stderr.slice(-2000)}`)), 30000)
    pending.set(id, (frame) => { clearTimeout(timer); resolve(frame) })
    child.stdin.write(`${JSON.stringify({ id, type, ...params })}\n`)
  })
}

async function settled(after) {
  const end = Date.now() + 30000
  while (Date.now() < end) {
    if (frames.slice(after).some((frame) => frame.type === 'agent_settled' || frame.type === 'agent_end')) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Agent did not settle: ${stderr.slice(-1500)}`)
}

try {
  const before = await command('get_session_stats')
  assert.equal(before.success, true, JSON.stringify(before))
  const early = before.data.contextSources
  assert(early && Array.isArray(early.sections) && early.sections.some((section) => section.name === 'preamble'), 'get_session_stats 带上下文明细')
  assert(early.contextFiles.some((file) => file.name.endsWith('AGENTS.md') && file.tokens > 0), '明细列出项目 AGENTS.md')
  assert(early.tools.some((tool) => tool.name === 'write' && tool.declared && !tool.mcp), '明细列出已声明的内置工具')

  const start = frames.length
  assert.equal((await command('prompt', { message: 'Rewrite crlf.txt, then fix code.ts.' })).success, true)
  await settled(start)
  assert.equal(await readFile(join(root, 'crlf.txt'), 'utf8'), 'new\r\nlines\r\n', 'write 覆盖 CRLF 文件时保留 CRLF')

  const editEnd = frames.find((frame) => frame.type === 'tool_execution_end' && frame.toolName === 'edit')
  const editText = JSON.stringify(editEnd?.result ?? editEnd)
  assert(editEnd?.isError === true, `edit 未命中应报错：${editText}`)
  assert(/Closest current text in the file \(lines 1-\d/.test(editText) && editText.includes('hello'), `edit 未命中时附最接近的现有文本：${editText}`)

  const after = await command('get_session_stats')
  assert.equal(after.data.contextSources.sections.map((s) => s.name).join(), early.sections.map((s) => s.name).join(), '会话进行后分段保持一致')
  console.log('✓ pi 内核：上下文明细、edit 未命中提示、write 保留 CRLF')
} finally {
  child.kill()
  server.close()
  await rm(root, { recursive: true, force: true }).catch(() => {})
}

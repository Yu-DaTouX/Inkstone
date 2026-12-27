import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startPiTest } from './lib/pi-rpc-test.mjs'

const computer = await import(new URL('../resources/pi-extensions/computer-tools.js', import.meta.url))
const guide = await import(new URL('../resources/pi-extensions/capability-guide.js', import.meta.url))

const CUA_PARAMS = {
  Snapshot: ['window','use_vision'], Screenshot: ['window'], DisplayInventory: [],
  Click: ['label','loc','foreground','button','clicks'], Type: ['label','text','clear','foreground'],
  Scroll: ['label','loc','foreground','direction','wheel_times'], Move: ['loc','from_loc','drag','duration'],
  Shortcut: ['shortcut','foreground'], Wait: ['duration'], WaitFor: ['window_name','text','timeout'],
  App: ['mode','name','executable','window_loc','window_size'], MultiSelect: ['labels'], MultiEdit: ['labels'], ControlStatus: ['release']
}

/** 真实 pi 一次收到三个电脑操作调用，返回宿主同时处理的最大数量。 */
async function runComputerBatch(cli, root) {
  const seen = { order: [], max: 0, results: [] }
  let live = 0
  const listen = (handle) => new Promise((done) => {
    const server = createServer(async (req, res) => {
      let raw = ''
      for await (const part of req) raw += part
      await handle(JSON.parse(raw), res)
    })
    server.listen(0, '127.0.0.1', () => done({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }))
  })
  const host = await listen(async (body, res) => {
    live += 1
    seen.max = Math.max(seen.max, live)
    seen.order.push(body.params.tool)
    await delay(80)
    live -= 1
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, summary: { done: body.params.tool } }))
  })
  const model = await listen(async (body, res) => {
    const results = body.messages.filter((message) => message.role === 'tool')
    seen.results = results.map((message) => JSON.stringify(message.content))
    const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
    const batch = [['computer_click', { loc: [1, 2] }], ['computer_scroll', { loc: [1, 2], direction: 'down' }], ['computer_shortcut', { shortcut: 'enter' }]]
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (results.length) res.write(chunk({ role: 'assistant', content: 'done' }) + chunk({}, 'stop'))
    else res.write(chunk({ role: 'assistant', tool_calls: batch.map(([name, args], index) => ({ index, id: `call-${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }) + chunk({}, 'tool_calls'))
    res.end('data: [DONE]\n\n')
  })
  const dirs = { agent: join(root, 'pi-agent'), home: join(root, 'pi-home') }
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true })
  await writeFile(join(dirs.agent, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl: `${model.url}/v1`, api: 'openai-completions', apiKey: 'local', models: [{ id: 'model', name: 'model', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 16000 }] } } }))
  await writeFile(join(dirs.agent, 'settings.json'), JSON.stringify({ packages: [], defaultProvider: 'fixture', defaultModel: 'model', defaultThinkingLevel: 'off' }))
  const pi = startPiTest(cli, ['--no-session', '--no-extensions', '--extension', resolve('resources/pi-extensions/computer-tools.js')], {
    cwd: dirs.home,
    env: {
      SystemRoot: process.env.SystemRoot || 'C:/Windows', PATH: process.env.PATH ?? '', TEMP: root, TMP: root, HOME: dirs.home, USERPROFILE: dirs.home, APPDATA: dirs.home, LOCALAPPDATA: dirs.home,
      PI_CODING_AGENT_DIR: dirs.agent, PI_OFFLINE: '1', YAN_MCP_SERVERS_FILE: process.env.YAN_MCP_SERVERS_FILE, ...hostEnv, YAN_CLI_URL: `${host.url}/`
    }
  })
  try {
    const sent = await pi.command('prompt', { message: '点一下再输入' })
    assert.ok(sent.success, sent.error)
    await pi.waitSettled(0)
    return seen
  } finally {
    await pi.stop()
    host.close()
    model.close()
  }
}

const hostEnv = { YAN_RUNNER_ID: 'primary', YAN_CLI_URL: 'http://127.0.0.1:1/', YAN_CLI_TOKEN: 't', YAN_SESSION_ID: 's1', YAN_PROJECT_ID: 'p1' }
const signal = new AbortController().signal
const root = await mkdtemp(join(tmpdir(), 'inkstone-computer-tools-'))
const originalEnv = { ...process.env }
const restoreEnv = () => {
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key]
  Object.assign(process.env, originalEnv)
}

try {
  const calls = []
  const tools = computer.createComputerTools(async (input) => {
    calls.push(input)
    return { ok: true, summary: { kind: 'mcp' }, data: { text: '["line1\\nline2"]\n[Image image/png saved to: C:/r/a.png.]', toolError: false, images: ['C:/r/a.png'] } }
  })
  assert.deepEqual(tools.map((tool) => tool.name), [
    'computer_snapshot', 'computer_screenshot', 'computer_displays', 'computer_click', 'computer_type', 'computer_scroll', 'computer_move',
    'computer_shortcut', 'computer_wait', 'computer_wait_for', 'computer_app', 'computer_multi_select', 'computer_multi_edit', 'computer_control'
  ])
  assert.ok(tools.every((tool) => tool.exposure === undefined), '电脑工具常驻，不靠 tool_search 中途加载（中途加工具会让历史思考块失效、缓存整段重写）')
  assert.ok(tools.every((tool) => tool.executionMode === 'sequential'), '同一批电脑操作按顺序执行，不互相抢桌面')
  assert.ok(tools.every((tool) => tool.parameters.type === 'object' && tool.parameters.additionalProperties === false))

  for (const tool of tools) {
    await tool.execute(`tc-${tool.name}`, {}, signal, undefined, { cwd: 'C:/w' })
  }
  const mcpTools = calls.map((call) => call.params.tool)
  assert.deepEqual(new Set(mcpTools), new Set(Object.keys(CUA_PARAMS)), '覆盖 Cua 白名单工具与 ControlStatus')
  assert.ok(calls.every((call) => call.command === 'mcp.call' && call.params.server === 'windows-mcp' && call.cwd === 'C:/w'), '全部经宿主 mcp.call（含审批）调用电脑操作兼容入口')
  for (const tool of tools) {
    const name = calls.find((call) => call.toolCallId === `tc-${tool.name}`).params.tool
    const allowed = CUA_PARAMS[name]
    const extra = Object.keys(tool.parameters.properties).filter((key) => !allowed.includes(key))
    assert.deepEqual(extra, [], `${tool.name} 只暴露 Cua 适配层 的 ${name} 参数`)
    assert.ok(!('save_path' in tool.parameters.properties), `${tool.name} 不暴露 save_path，图片仍由宿主落盘`)
    for (const key of tool.parameters.required ?? []) assert.ok(allowed.includes(key))
  }

  calls.length = 0
  const click = tools.find((tool) => tool.name === 'computer_click')
  const clicked = await click.execute('tc-1', { loc: [10, 20], clicks: 2 }, signal, undefined, { cwd: 'C:/w' })
  assert.deepEqual(calls[0].params, { server: 'windows-mcp', tool: 'Click', arguments: { loc: [10, 20], clicks: 2 }, via: 'computer_click' })
  assert.equal(calls[0].toolCallId, 'tc-1')
  assert.equal(clicked.content[0].text, 'line1\nline2\n[Image image/png saved to: C:/r/a.png.]', 'windows-mcp 的 JSON 字符串数组展开成原文，图片路径保留')
  assert.deepEqual(clicked.details.images, ['C:/r/a.png'])
  assert.equal(clicked.isError, undefined)

  assert.equal(computer.computerResult({ ok: true, data: { text: '{"code": "USER_CONTROL"}', toolError: true } }).isError, true, 'windows-mcp 报错原样回给模型并标错')
  assert.equal(computer.computerResult({ ok: false, error: '没有得到用户确认', code: 'mcp_call_denied' }).isError, true, '审批拒绝标错')
  assert.match(computer.computerResult({ ok: false, error: 'x', code: 'mcp_call_denied' }).content[0].text, /^Computer action failed: x$/)
  assert.equal(computer.computerResult({ ok: false, cancelled: true }).isError, undefined, '取消不算错误')
  assert.equal(computer.computerResult({ ok: true, data: { text: '[not json' } }).content[0].text, '[not json')
  assert.equal(computer.computerResult({ ok: true, summary: { a: 1 } }).content[0].text, '{"a":1}')

  const serversFile = join(root, 'mcp-servers.json')
  process.env.YAN_MCP_SERVERS_FILE = serversFile
  for (const [config, projectId, expected] of [
    [{ enabled: true, projectEnabled: { p1: false } }, 'p1', false],
    [{ enabled: false, projectEnabled: { p1: true } }, 'p1', true],
    [{ enabled: false, projectEnabled: { p1: true } }, 'p2', false],
    [{ projectScope: 'p1' }, 'p2', false],
    [{ projectScope: 'p1' }, undefined, false],
    [{ projectScope: 'p1', enabled: false, projectEnabled: { p1: true } }, 'p1', false],
    [{ projectScope: 'p1' }, 'p1', true]
  ]) {
    await writeFile(serversFile, JSON.stringify([{ id: 'windows-mcp', ...config }]))
    assert.equal(computer.computerUseEnabled({ YAN_MCP_SERVERS_FILE: serversFile, YAN_PROJECT_ID: projectId }), expected, '电脑工具注册应与当前项目开关一致')
  }
  await writeFile(serversFile, JSON.stringify({ servers: [{ id: 'windows-mcp', enabled: false }] }))
  assert.equal(computer.computerUseEnabled(), false, '停用的条目不算启用')
  await writeFile(serversFile, JSON.stringify([{ id: 'windows-mcp' }]))
  assert.equal(computer.computerUseEnabled(), true, '数组形式且未写 enabled 视为启用')

  const register = () => {
    const seen = []
    computer.default({ registerTool: (tool) => seen.push(tool.name) })
    return seen
  }
  assert.equal(register().length, 0, '没有宿主入口（子代理）不注册')
  Object.assign(process.env, hostEnv)
  assert.equal(register().length, process.platform === 'win32' ? 14 : 0, 'Windows 上开启电脑操作时注册全部工具')
  await writeFile(serversFile, JSON.stringify([]))
  assert.equal(register().length, 0, '没开电脑操作不注册')
  await writeFile(serversFile, JSON.stringify([{ id: 'windows-mcp' }]))

  const vision = { input: ['text', 'image'] }
  const textOnly = { input: ['text'] }
  const toolGuide = guide.computerUseGuide(vision, true)
  assert.match(toolGuide, /attached image/)
  assert.doesNotMatch(toolGuide, /read tool/)
  const file = join(root, 'window.png')
  await writeFile(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
  const runtime = new URL('../resources/pi-runtime/', import.meta.url)
  const { generation } = JSON.parse(await readFile(new URL('current.json', runtime), 'utf8'))
  const argv = process.argv[1]
  try {
    process.argv[1] = fileURLToPath(new URL(generation + '/dist/bundle/cli.js', runtime))
    let captures = 0
    const [snapshot, screenshot] = computer.createComputerTools(async () => {
      captures++
      return { ok: true, data: { images: [file], text: `<external-content source="mcp:windows-mcp/Screenshot">\n[Image image/png saved to: ${file}. Models that accept images can open it with the read tool; text-only models cannot see it.]\n</external-content>` } }
    })
    const run = (tool, model, params = {}) => tool.execute('shot', params, signal, undefined, { model })
    for (const result of [await run(screenshot, vision), await run(snapshot, vision, { use_vision: true })]) {
      assert.deepEqual(result.content.map(p => p.type), ['text', 'image'])
      assert.match(result.content[0].text, /^<external-content/)
      assert.doesNotMatch(result.content[0].text, /read tool/)
      assert.equal(result.content[1].mimeType, 'image/png')
      assert.ok(result.content[1].data.length)
      assert.deepEqual(result.details.images, [file])
    }
    assert.equal(captures, 2)
    await writeFile(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAACgAAAABAAQAAAAD+BxNXAAAAK0lEQVR4nO3BMQEAAADCoPVPbQ0PoAAAAAAAAAAAAAAAAAAAAAAAAACAdwNQQAABjYAbrAAAAABJRU5ErkJggg==', 'base64'))
    const wide = await run(screenshot, vision)
    assert.match(wide.content[0].text, /original 2560x64.*Multiply coordinates by 1\.28/)
    assert.equal(wide.content[1].type, 'image')
    assert.equal((await run(screenshot, textOnly)).content.length, 1)
    assert.equal((await run(snapshot, vision, { use_vision: false })).content.length, 1)
    await rm(file)
    const fallback = await run(screenshot, vision)
    assert.equal(fallback.content.length, 1)
    assert.match(fallback.content[0].text, /read tool/)
  } finally {
    process.argv[1] = argv
  }
  if (process.platform === 'win32') {
    const batch = await runComputerBatch(fileURLToPath(new URL(generation + '/dist/bundle/cli.js', runtime)), root)
    assert.deepEqual(batch.order, ['Click', 'Scroll', 'Shortcut'], '真实 pi：同批电脑操作按模型给出的顺序到达宿主')
    assert.equal(batch.max, 1, '真实 pi：同批电脑操作不重叠')
    assert.equal(batch.results.length, 3, '真实 pi：三个结果都交回模型')
  }
  assert.doesNotMatch(toolGuide, /tool_search/, '工具常驻后不再要求先 tool_search')
  assert.match(toolGuide, /computer_snapshot \(use_vision=false\)/)
  assert.match(toolGuide, /call computer_screenshot .* only when you need to see the picture/)
  assert.match(toolGuide, /computer_control with release=true/)
  assert.doesNotMatch(toolGuide, /yan mcp|call\.json/, '有原生工具时不再要求写 call.json')
  const toolText = guide.computerUseGuide(textOnly, true)
  assert.match(toolText, /never call computer_screenshot/)
  assert.doesNotMatch(toolText, /read tool/)
  const cliGuide = guide.computerUseGuide(vision)
  assert.match(cliGuide, /yan mcp call --request-file call\.json/, '没有原生工具时保留 yan mcp 路线')
  assert.match(cliGuide, /Snapshot \(use_vision=false\)/)
  assert.match(cliGuide, /ControlStatus with release=true/)
  assert.equal(guide.COMPUTER_USE_GUIDE, cliGuide)

  const hookFor = (allTools) => {
    let hook
    guide.default({
      registerTool: () => {},
      on: (name, fn) => { if (name === 'before_agent_start') hook = fn },
      getActiveTools: () => ['read', ...allTools],
      getAllTools: () => ['read', ...allTools].map((name) => ({ name }))
    })
    return hook
  }
  const withTools = {}
  hookFor(['computer_snapshot'])({ systemPrompt: 'BASE', systemPromptOptions: { sections: withTools } }, { model: vision })
  assert.equal(withTools.inkstone_computer_use, toolGuide, '工具已注册时提示指向 computer_* 工具')
  const withoutTools = {}
  hookFor(['tool_search'])({ systemPrompt: 'BASE', systemPromptOptions: { sections: withoutTools } }, { model: vision })
  assert.equal(withoutTools.inkstone_computer_use, cliGuide, '工具没注册（会话中途才开启）时退回 yan mcp 说明')
  await writeFile(serversFile, JSON.stringify([]))
  const disabled = {}
  hookFor(['tool_search', 'computer_snapshot'])({ systemPrompt: 'BASE', systemPromptOptions: { sections: disabled } }, { model: vision })
  assert.equal(disabled.inkstone_computer_use, '', '没开电脑操作时分区为空')

  const sizes = tools.map((tool) => JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }).length)
  console.log(`computer tools ok (${tools.length} resident tools, definitions ${sizes.reduce((a, b) => a + b, 0)} chars; guide ${toolGuide.length} chars vs ${cliGuide.length})`)
} finally {
  restoreEnv()
  await rm(root, { recursive: true, force: true })
}

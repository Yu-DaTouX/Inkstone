import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { createJiti } from 'jiti'
import { pollFor } from './lib/subagent-test-fixtures.mjs'

const cwd = await mkdtemp(join(tmpdir(), 'yan-subagent-images-'))
const archiveDir = join(cwd, 'archive')
process.env.YAN_DATA_DIR = cwd
process.env.PI_CODING_AGENT_DIR = join(cwd, 'pi')
const jiti = createJiti(import.meta.url)
const { SubagentController } = await jiti.import('../src/main/subagents.ts')
const { SubagentService } = await jiti.import('../src/main/subagent-service.ts')
const { AntigravitySubagentRpc } = await jiti.import('../src/main/antigravity-subagent-rpc.ts')
const { splitSubagentImageLegend, withSubagentImageLegend } = await jiti.import('../src/shared/subagent-images.ts')
const { normalizeAgentCall, promptHash, subagentStartParams } = await jiti.import('../src/main/workflows/agent-options.ts')

const png = (tail) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tail)])
const b64 = (tail) => png(tail).toString('base64')
const stored = join(cwd, '存 图.png')
await writeFile(stored, png('three'))
await writeFile(join(cwd, 'mock.png'), png('mock'))
await writeFile(join(cwd, 'notes.png'), 'token=secret')

const messages = [
  { id: 'm1', role: 'user', text: '先看这张', timestamp: 100, images: [{ mimeType: 'image/png', data: b64('old') }] },
  { id: 'm2', role: 'assistant', text: '好', timestamp: 110 },
  { id: 'm3', role: 'user', text: '你看一下这些功能\n交给它做', timestamp: 200, images: [
    { mimeType: 'image/png', data: b64('one') },
    { mimeType: 'image/png', data: b64('two') },
    { mimeType: 'image/png', data: '', url: pathToFileURL(stored).href }
  ] },
  { id: 'm4', role: 'user', text: '开始吧', timestamp: 300 }
]
const context = { cwd, parentSessionId: 'sess', model: 'p/sees' }

let rpc
let finished
let readState = () => ({})
const controller = (extra = {}) => new SubagentController({
  cwd, parentSessionId: 'sess', archiveDir, freeMemory: () => 8 * 1024 ** 3, onChange() {},
  onFinished(run) { finished = run },
  prepare: async (rootCwd, _id, isolation) => ({ isolation, rootCwd, cwd: rootCwd }),
  createRpc({ args }) {
    const handlers = new Map()
    const dir = args[args.indexOf('--session-dir') + 1]
    const own = {
      running: false, prompts: [], resumed: args.includes('--session'),
      on(event, listener) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); return own },
      emit(event, payload) { for (const listener of handlers.get(event) ?? []) listener(payload) },
      spawn() { own.running = true },
      async command(type, payload, options) {
        if (type === 'get_state') return { success: true, data: readState() }
        if (type !== 'prompt') return { success: true }
        own.prompts.push({ ...payload, timeoutMs: options?.timeoutMs })
        const message = { role: 'user', content: [{ type: 'text', text: payload.message }, ...(payload.images ?? [])], timestamp: Date.now() }
        own.emit('event', { type: 'message_start', message })
        own.emit('event', { type: 'message_end', message })
        if (!own.resumed) {
          await mkdir(dir, { recursive: true })
          await writeFile(join(dir, 'session.jsonl'), [
            { type: 'session', version: 3, id: 'child', cwd, timestamp: new Date().toISOString() },
            { type: 'message', id: 'a1', parentId: null, timestamp: new Date().toISOString(), message }
          ].map((line) => JSON.stringify(line)).join('\n') + '\n')
        }
        return { success: true, data: { disposition: 'started' } }
      },
      async close() { own.running = false }
    }
    rpc = own
    return own
  },
  ...extra
})
const finish = async () => {
  finished = undefined
  rpc.emit('event', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '做完了' }], stopReason: 'stop' } })
  rpc.emit('event', { type: 'agent_settled' })
  assert.ok(await pollFor(() => !!finished, 5000), '子代理正常收尾')
}

let sent = messages
const service = new SubagentService({
  listModels: async () => [{ label: 'p/sees', images: true }, { label: 'p/blind', images: false }],
  resolveModelLabel: async (requested) => ({ ok: true, label: requested }),
  forkSource: () => ({ model: 'p/sees', cwd, sessionFile: join(cwd, 'none.jsonl'), args: [] }),
  sessionMessages: () => sent
})
let ctrl = controller()
service.get = async () => ctrl
const run = (action, params, ctx = context) => service.capabilityHost.run(`subagent.${action}`, params, ctx)
const start = (params = {}, ctx) => run('start', { task: '照图做菜单', isolation: 'none', ...params }, ctx)
const images = (...tails) => tails.map((tail) => ({ type: 'image', data: b64(tail), mimeType: 'image/png' }))

const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  res.end(JSON.stringify({ ok: true, summary: JSON.parse(body).params }))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const cli = async (...args) => {
  const { stdout } = await promisify(execFile)(process.execPath, ['resources/yan-cli/yan.mjs', 'subagent', ...args], {
    env: { YAN_CLI_URL: `http://127.0.0.1:${server.address().port}`, YAN_CLI_TOKEN: 'test', YAN_SESSION_ID: 'test', YAN_PROJECT_ID: 'test' }
  })
  return JSON.parse(stdout).summary
}

try {
  // 派发：只带点名的图，顺序和编号照主会话
  const first = await start({ images: ['图1', '图3', 'mock.png'] })
  assert.deepEqual(rpc.prompts[0].images, images('one', 'three', 'mock'))
  assert.ok(rpc.prompts[0].message.endsWith('（随附 3 张图，按顺序：图1、图3、mock.png）'), rpc.prompts[0].message)
  assert.ok(rpc.prompts[0].timeoutMs >= 30_000, '带图时给 pi 留出压缩时间')
  assert.deepEqual(first.summary.images, ['图1', '图3', 'mock.png'])
  assert.equal(first.summary.imagesFrom, '你看一下这些功能 交给它做')
  const live = ctrl.get(first.summary.id)
  assert.equal(live.images.length, 3)
  assert.ok(live.images.every((image) => image.data === '' && image.url.startsWith('file:')), '界面拿文件地址，不带原始数据')
  assert.deepEqual(await readFile(fileURLToPath(live.images[0].url)), png('one'))
  assert.ok(live.transcript[0].images.every((image) => image.data === '' && image.url), '记录里的图也只留地址')

  // 运行中补充
  const steer = await run('send', { id: first.summary.id, message: '再看这张', images: 'prev:图1' })
  assert.deepEqual(rpc.prompts[1].images, images('old'))
  assert.equal(rpc.prompts[1].streamingBehavior, 'steer')
  assert.equal(steer.summary.imagesFrom, '先看这张')
  await run('send', { id: first.summary.id, message: '只有文字' })
  assert.equal(Object.hasOwn(rpc.prompts[2], 'images'), false)
  assert.equal(rpc.prompts[2].timeoutMs, 10_000)

  // 结束后续接、重启后续接
  await finish()
  await run('send', { id: first.summary.id, message: '按图2 改', images: [2] })
  assert.equal(rpc.resumed, true)
  assert.deepEqual(rpc.prompts[0].images, images('two'))
  await finish()
  await ctrl.stopAll()
  ctrl = controller()
  await ctrl.loadHistory()
  const restored = await ctrl.getFull(first.summary.id)
  assert.deepEqual(restored.images, live.images, '重启后任务书上的图还在')
  await run('send', { id: first.summary.id, message: '继续', images: 'mock.png' })
  assert.equal(rpc.resumed, true)
  assert.deepEqual(rpc.prompts[0].images, images('mock'))

  // 不点名就不带
  const plain = await start()
  assert.equal(Object.hasOwn(rpc.prompts[0], 'images'), false)
  assert.equal(rpc.prompts[0].message, '照图做菜单')
  assert.equal(plain.data.images, undefined)

  // 看不了图、编号不存在、文件不是图片：都不派出
  const before = ctrl.list().length
  for (const [params, code] of [
    [{ images: '图1', model: 'p/blind' }, 'subagent_model_no_images'],
    [{ images: '图4' }, 'subagent_image_missing'],
    [{ images: 'prev2:图1' }, 'subagent_image_missing'],
    [{ images: 'gone.png' }, 'subagent_image_missing'],
    [{ images: 'notes.png' }, 'subagent_image_invalid'],
    [{ images: true }, 'subagent_image_invalid'],
    [{ images: Array.from({ length: 11 }, (_, i) => `a${i}.png`) }, 'subagent_image_invalid'],
    [{ images: '图1', fork: true }, 'subagent_fork_images']
  ]) await assert.rejects(start(params), { code }, JSON.stringify(params))
  sent = undefined
  await assert.rejects(start({ images: '图1' }), { code: 'subagent_image_missing' })
  sent = messages
  assert.equal(ctrl.list().length, before)
  assert.match((await run('models', {})).summary.models.find((line) => line.startsWith('p/blind')), /看不了图片|no image input/)

  // 列表查不到的模型，启动后 pi 报告看不了图
  readState = () => ({ model: { provider: 'x', id: 'late', input: ['text'] } })
  await assert.rejects(start({ images: '图1', model: 'late' }), { code: 'subagent_model_no_images' })
  assert.equal(rpc.prompts.length, 0, '没有把图悄悄丢掉再派出去')
  readState = () => ({})

  // 等额度时收下的图，恢复后一起送
  const quota = { full: true }
  await ctrl.stopAll()
  ctrl = controller({ quotaWatch: { waiting() {}, check: async () => ({ windows: [{ id: 'five', label: '5h', used: quota.full ? 100 : 1, total: 100, ...(quota.full ? { resetAt: Date.now() + 200 } : {}) }], accounts: 1 }) } })
  const waiting = await start({ model: 'anthropic/claude-test' })
  rpc.emit('event', { type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: "You've hit your usage limit. Your limit resets at 5pm." } })
  rpc.emit('event', { type: 'agent_settled' })
  assert.ok(await pollFor(() => !!ctrl.get(waiting.summary.id)?.quotaWait, 5000))
  const queued = await run('send', { id: waiting.summary.id, message: '补一张', images: '图2' })
  assert.equal(queued.summary.delivery, 'queued')
  quota.full = false
  assert.ok(await pollFor(() => rpc.prompts.length >= 3, 15_000), '额度恢复后送出排队的消息')
  assert.deepEqual(rpc.prompts.at(-1).images, images('two'))

  // 工作流按启动时刻取图
  await start({ images: '图1' }, { ...context, imagesBefore: 150 })
  assert.deepEqual(rpc.prompts[0].images, images('old'))
  const call = normalizeAgentCall('照图做', { images: [' 图1 ', 'mock.png'] })
  assert.deepEqual(subagentStartParams(call.prompt, call.options).images, ['图1', 'mock.png'])
  assert.notEqual(promptHash(call.prompt, call.options), promptHash(call.prompt, {}), '换了图就不能复用旧结果')

  // Antigravity 子代理
  const agy = []
  const agyRpc = new AntigravitySubagentRpc(cwd, 'gemini', async () => false, { launch: () => ({
    acpSessionId: 's', async start() { return { current: 'gemini', available: [{ id: 'gemini' }] } },
    async confirmPromptMode() { return { current: 'gemini', available: [{ id: 'gemini' }] } },
    async prompt(...args) { agy.push(args); return 'end_turn' }, clearTools() {}, reply() {}, cancel() {}, async close() {}
  }) })
  const echoed = []
  agyRpc.on('event', (event) => { if (event.type === 'message_end' && event.message.role === 'user') echoed.push(event.message) })
  agyRpc.spawn()
  await agyRpc.command('get_state', undefined, { timeoutMs: 2000 })
  assert.equal((await agyRpc.command('prompt', { message: '看图', images: images('one') })).success, true)
  assert.ok(await pollFor(() => agy.length === 1, 2000))
  assert.deepEqual(agy[0][4], [{ data: b64('one'), mimeType: 'image/png' }])
  assert.deepEqual(echoed[0].content[1], images('one')[0])
  await agyRpc.close()

  // 说明行：界面拆出来贴在缩略图上；张数不符时不动原文
  const text = withSubagentImageLegend('做菜单', ['图1', 'a、b.png'])
  assert.deepEqual(splitSubagentImageLegend(text, 2), { text: '做菜单', labels: ['图1', 'a b.png'] })
  assert.deepEqual(splitSubagentImageLegend(`${text}\n\n边界：只改菜单`, 2), { text: '做菜单\n\n边界：只改菜单', labels: ['图1', 'a b.png'] })
  assert.deepEqual(splitSubagentImageLegend(text, 1), { text, labels: [] })
  assert.deepEqual(splitSubagentImageLegend(withSubagentImageLegend('Build it', ['img2']), 1), { text: 'Build it', labels: ['img2'] })

  // 命令行
  assert.deepEqual((await cli('start', '--task', 'x', '--images', '图1，img3,prev:图2,mock.png')).images, ['图1', 'img3', 'prev:图2', join(process.cwd(), 'mock.png')])
  const alias = await cli('send', '--id', 'sub-a1b2c3d4', '--message', 'x', '--image', '图2')
  assert.deepEqual([alias.images, alias.image], [['图2'], undefined])
  await assert.rejects(cli('start', '--task', 'x', '--images'))
  console.log('子代理附图：全部通过')
} finally {
  server.close()
  await ctrl.stopAll()
  await rm(cwd, { recursive: true, force: true })
}

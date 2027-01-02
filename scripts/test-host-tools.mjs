import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { reportSkip } from './lib/test-skip.mjs'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

import { join } from 'node:path'

const hostTools = await import(new URL('../resources/pi-extensions/host-tool-call.js', import.meta.url))
const question = await import(new URL('../resources/pi-extensions/question.js', import.meta.url))
const guide = await import(new URL('../resources/pi-extensions/capability-guide.js', import.meta.url))
const phone = await import(new URL('../resources/pi-extensions/phone-tools.js', import.meta.url))

const env = { YAN_RUNNER_ID: 'primary', YAN_CLI_URL: 'http://127.0.0.1:1/', YAN_CLI_TOKEN: 't', YAN_SESSION_ID: 's1', YAN_PROJECT_ID: 'p1' }
assert.equal(hostTools.hostToolsAvailable(env), true)
assert.equal(hostTools.hostToolsAvailable({ ...env, YAN_RUNNER_ID: '' }), false, '子代理没有 YAN_RUNNER_ID，不注册宿主工具')
assert.equal(hostTools.hostToolsAvailable({}), false)

await withTestDir('inkstone-host-tools-', async (dir) => {
  const resultFile = join(dir, 'result.json')
  await writeFile(resultFile, JSON.stringify({ question: 'Q?', options: ['A', 'B'], answer: 'A', cancelled: false }))
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url, init, body: JSON.parse(init.body) })
    return { json: async () => ({ ok: true, summary: { kind: 'question' }, resultFile }) }
  }
  const ok = await hostTools.callHostTool({ command: 'question.ask', params: { question: 'Q?' }, toolCallId: 'call-1', cwd: 'C:/p', env, fetchImpl })
  assert.equal(ok.ok, true)
  assert.equal(ok.data.answer, 'A')
  assert.equal(seen[0].url, env.YAN_CLI_URL)
  assert.equal(seen[0].init.headers.authorization, 'Bearer t')
  assert.deepEqual(seen[0].body.params.toolCall, { id: 'call-1', cwd: 'C:/p', subagent: false })
  assert.equal(seen[0].body.sessionId, 's1')
  assert.equal(seen[0].body.projectId, 'p1')

  const controller = new AbortController()
  controller.abort()
  const aborted = await hostTools.callHostTool({ command: 'question.ask', params: {}, toolCallId: 'c', signal: controller.signal, env,
    fetchImpl: async () => { const error = new Error('aborted'); error.name = 'AbortError'; throw error } })
  assert.deepEqual([aborted.ok, aborted.cancelled], [false, true])
  const refused = await hostTools.callHostTool({ command: 'tasks.apply', params: {}, toolCallId: 'c', env,
    fetchImpl: async () => ({ json: async () => ({ ok: false, error: 'bad', code: 'task_bad' }) }) })
  assert.deepEqual([refused.ok, refused.error, refused.code], [false, 'bad', 'task_bad'])
  assert.equal((await hostTools.callHostTool({ command: 'x', params: {}, toolCallId: 'c', env: {} })).ok, false)
  const missingFile = await hostTools.callHostTool({ command: 'tasks.apply', params: {}, toolCallId: 'c', env,
    fetchImpl: async () => ({ json: async () => ({ ok: true, summary: { kind: 'tasks' }, resultFile: join(dir, 'gone.json') }) }) })
  assert.deepEqual([missingFile.ok, missingFile.code], [false, 'result_unreadable'], '结果文件读不到时不伪装成成功')
  assert.match(guide.todosResult(missingFile).content[0].text, /could not be read/)
  const noFileExpected = await hostTools.callHostTool({ command: 'x', params: {}, toolCallId: 'c', env, fetchImpl: async () => ({ json: async () => ({ ok: true, summary: {} }) }) })
  assert.equal(noFileExpected.ok, true, '宿主本来就没有结果文件的命令仍算成功')

  const answered = question.questionResult({ ok: true, data: { question: 'Q?', options: ['A'], answer: 'A', cancelled: false } })
  assert.match(answered.content[0].text, /^Answer: A/)
  assert.equal(answered.details.answer, 'A')
  assert.equal(answered.isError, undefined)
  const dismissed = question.questionResult({ ok: true, data: { question: 'Q?', answer: null, cancelled: true } })
  assert.match(dismissed.content[0].text, /Do not guess/)
  assert.match(dismissed.content[0].text, /stop and wait for the user/)
  const empty = question.questionResult({ ok: true, data: { question: 'Q?', answer: null, cancelled: false } })
  assert.match(empty.content[0].text, /empty answer/)
  assert.match(empty.content[0].text, /stop and wait for the user/, '空答案和主动关掉一样停下等用户')
  const form = question.questionResult({ ok: true, data: { question: 'Q?', fields: [{ name: 'a' }], answers: { a: 1 }, answer: 'a: 1', cancelled: false } })
  assert.match(form.content[0].text, /"a":1/)
  assert.equal(question.questionResult({ ok: false, error: 'timeout' }).isError, true)
  const timedOut = question.questionResult({ ok: false, error: '问题等待超时，未猜测用户答案', code: 'question_timeout' })
  assert.equal(timedOut.isError, undefined)
  assert.match(timedOut.content[0].text, /best judgment/)
  assert.match(timedOut.content[0].text, /state the assumption/)
  assert.doesNotMatch(timedOut.content[0].text, /Do not guess/)
  assert.equal(timedOut.details.timedOut, true)
  assert.equal(question.questionResult({ ok: false, cancelled: true, error: 'cancelled' }).isError, undefined)

  const calls = []
  const tool = question.createQuestionTool(async (input) => { calls.push(input); return { ok: true, data: { question: 'Q?', answer: 'B', cancelled: false } } })
  const signal = new AbortController().signal
  const result = await tool.execute('tc-9', { question: 'Q?', options: ['A', 'B'] }, signal, undefined, { cwd: 'C:/w' })
  assert.equal(calls[0].command, 'question.ask')
  assert.equal(calls[0].toolCallId, 'tc-9')
  assert.equal(calls[0].cwd, 'C:/w')
  assert.equal(calls[0].signal, signal)
  assert.match(result.content[0].text, /Answer: B/)

  assert.equal(question.asksForSecret('请提供数据库密码'), true)
  assert.equal(question.asksForSecret('What is your API key?'), true)
  for (const text of ['请提供 API key 变量的值', '请粘贴 token header', 'Please enter your API key env value', '请粘贴连接串地址']) assert.equal(question.asksForSecret(text), true, `带变量、请求头等字样仍按密文收集：${text}`)
  assert.equal(question.asksForSecret('密码策略放在哪个文件？'), false, '只提到密码、没有索要时不切密文')
  assert.equal(question.asksForSecret('要继续吗？'), false)
  const detected = question.protectSecretRequest({ question: '请输入 GitHub token 和密码' })
  assert.equal(detected.fields[0].kind, 'secret')
  assert.equal(detected.fields[0].detected, true)
  assert.equal(question.protectSecretRequest({ question: '请提供密码', options: ['A', 'B'] }).fields, undefined, '有选项的问题不改')
  const secretForm = question.protectSecretRequest({ question: 'Q', fields: [{ name: 'pw', label: '数据库密码', kind: 'text' }, { name: 'host', label: '主机', kind: 'text' }] })
  assert.deepEqual(secretForm.fields.map((f) => f.kind), ['secret', 'text'], '表单里只转标签是秘密的文本字段')
  for (const text of ['What is the client secret?', 'Please paste your GitHub token', 'Enter your PIN', 'Enter your pin', 'Please paste the OpenAI key', 'Paste the bearer token', 'Give me the license key', '请提供数据库的 token', '请输入你的 PAT', 'Please provide the Anthropic key', '请输入 PIN 码', 'Enter the password reset code', 'Enter one of your recovery codes', 'Please paste the database connection string', '请粘贴数据库连接串', 'Enter the MFA code', 'Paste your MFA secret', '请输入 2FA 验证码']) {
    assert.equal(question.asksForSecret(text), true, `识别为索要密文：${text}`)
  }
  for (const text of ['Which password manager do you use? Tell me', 'What is the API key rotation policy? I need to know', 'Should I pin the dependency version? Tell me', 'What is the token limit for this model?', 'Press the Enter key or tell me to stop?', 'What is the primary key of the users table?', 'What is the key difference? Tell me', 'Please tell me the secretary name', '请告诉我密码策略写在哪里', 'Which Redis key do you need?', 'Do we need MFA on this account?', 'What is the Redis key prefix? Tell me', 'Which pin is wired to the LED? Should I pin the version?', 'Can you pin the package and tell me?', 'What type of password do you need?', 'Which Redis key is in the data center?', '需要给这个账户开 MFA 吗？', 'What is the connection string format? Tell me']) {
    assert.equal(question.asksForSecret(text), false, `不误判为索要密文：${text}`)
  }
  const placeholderForm = question.protectSecretRequest({ question: 'Q', fields: [{ name: 'login', label: 'Login', kind: 'text', placeholder: 'your password' }, { name: 'user', label: 'User', kind: 'text', placeholder: 'name' }] })
  assert.deepEqual(placeholderForm.fields.map((f) => f.kind), ['secret', 'text'], '表单字段的 placeholder 也参与识别')
  const policyForm = question.protectSecretRequest({ question: 'Q', fields: [{ name: 'policy', label: 'Password policy', kind: 'text' }, { name: 'tok', label: 'GitHub token', kind: 'text' }] })
  assert.deepEqual(policyForm.fields.map((f) => f.kind), ['text', 'secret'], '密码策略之类的字段不转，token 字段转')

  const held = {}
  const store = question.createSecretStore(held)
  const secretValue = 'hunter2-value'
  const secretCalls = []
  const secretTool = question.createQuestionTool(async (input) => {
    secretCalls.push(input)
    return { ok: true, secrets: { YAN_SECRET_VALUE: secretValue, BAD_NAME: 'x' }, data: { question: 'Q', fields: [], answers: { value: '已提供' }, answer: 'Q：已提供', cancelled: false } }
  }, store)
  const secretResult = await secretTool.execute('tc-s', { question: '请提供密码' }, undefined, undefined, {})
  assert.equal(secretCalls[0].params.fields[0].kind, 'secret')
  assert.equal(held.YAN_SECRET_VALUE, secretValue)
  assert.equal(held.BAD_NAME, undefined, '只接受 YAN_SECRET_ 前缀，不能覆盖其他环境变量')
  assert.ok(!JSON.stringify(secretResult).includes(secretValue), '给模型的结果和 details 都没有原文')
  assert.match(secretResult.content[0].text, /\$YAN_SECRET_VALUE/)

  const masked = question.maskToolResult({ content: [
    { type: 'text', text: `a ${secretValue} b ${Buffer.from(secretValue).toString('base64')}` },
    { type: 'image', data: 'x' }
  ] }, store.values())
  assert.equal(masked.content[0].text, 'a [REDACTED] b [REDACTED]')
  assert.equal(masked.content[1].type, 'image')
  assert.equal(question.maskToolResult({ content: [{ type: 'text', text: 'clean' }] }, store.values()), undefined)
  assert.equal(question.maskSecrets('abc abc', ['abc']), 'abc abc', '太短的值不替换，免得误伤输出')
  store.clear()
  assert.equal(held.YAN_SECRET_VALUE, undefined)
  assert.deepEqual(store.values(), [])

  const handlers = {}
  const previous = process.env.YAN_SECRET_LEFT
  question.default({ on: (name, fn) => { handlers[name] = fn } })
  assert.equal(typeof handlers.tool_result, 'function')
  assert.equal(typeof handlers.session_start, 'function')
  assert.equal(previous, undefined)

  const { build } = await import('esbuild')
  const formOut = join(dir, 'question-form.mjs')
  await build({ entryPoints: ['src/shared/question-form.ts'], outfile: formOut, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' })
  const qf = await import(new URL(`file:///${formOut.replaceAll('\\', '/')}`).href)
  const fields = qf.parseQuestionFields([{ name: 'db-pw', label: '密码', kind: 'secret', detected: true }, { name: 'host', label: '主机', kind: 'text' }])
  assert.equal(fields[0].detected, true)
  const rawAnswer = JSON.stringify({ 'db-pw': ' sp ace\n', host: 'h1' })
  const parsedAnswers = qf.parseQuestionAnswers(fields, rawAnswer)
  assert.equal(parsedAnswers['db-pw'], ' sp ace', '密文不去空格，只去结尾换行')
  const split = qf.separateSecrets(fields, parsedAnswers, rawAnswer)
  assert.deepEqual(split.secrets, { YAN_SECRET_DB_PW: ' sp ace' })
  assert.notEqual(split.answers['db-pw'], ' sp ace')
  assert.equal(split.answers.host, 'h1')
  assert.ok(!qf.summarizeAnswers(fields, split.answers).includes('sp ace'))
  const plainRaw = JSON.stringify({ 'db-pw': 'not secret', [qf.QUESTION_PLAIN_KEY]: ['db-pw'] })
  const plainSplit = qf.separateSecrets(fields, qf.parseQuestionAnswers(fields, plainRaw), plainRaw)
  assert.deepEqual(plainSplit.secrets, {}, '用户选了按普通文本回答')
  assert.equal(plainSplit.answers['db-pw'], 'not secret')
  const declared = qf.parseQuestionFields([{ name: 'pw', label: '密码', kind: 'secret' }])
  const forgedRaw = JSON.stringify({ pw: 'v', [qf.QUESTION_PLAIN_KEY]: ['pw'] })
  assert.deepEqual(qf.separateSecrets(declared, qf.parseQuestionAnswers(declared, forgedRaw), forgedRaw).secrets, { YAN_SECRET_PW: 'v' }, '模型声明的密文字段不能转普通文本')

  const todoCalls = []
  const todos = guide.createTodosTool(async (input) => {
    todoCalls.push(input)
    return { ok: true, data: { action: 'update', revision: 2, skipped: [], todos: [{ text: 'read', done: true, status: 'done' }, { text: 'write', done: false, status: 'running' }] } }
  })
  const todoResult = await todos.execute('tc-1', { items: ['read', 'write'] }, signal, undefined, { cwd: 'C:/w' })
  assert.equal(todoCalls[0].command, 'tasks.apply')
  assert.equal(todoCalls[0].params.operationId, 'tc-1', '工具调用 id 作为幂等 operationId')
  assert.deepEqual([todoCalls[0].params.action, todoCalls[0].params.items], ['update', ['read', 'write']])
  assert.equal(todoResult.content[0].text, 'Step 2 of 2 in progress: write', '成功只回一行，不把整份清单念一遍')
  assert.equal(todoResult.details.revision, 2)
  await todos.execute('tc-2', { items: [{ text: 'only items' }] }, signal, undefined, { cwd: 'C:/w' })
  assert.equal(todoCalls[1].params.action, 'set', '缺 action 但带 items 时按 set 处理')
  assert.equal(todos.parameters.required, undefined)
  for (const empty of [{}, { index: 1 }, { items: [], advance: false, done: [], start: 0 }]) {
    assert.equal((await todos.execute('tc-3', empty, signal, undefined, { cwd: 'C:/w' })).isError, true, '什么都没说时直接返回错误')
  }
  assert.equal(todoCalls.length, 2, '什么都没说时不发起宿主调用，空的 items 也不会清掉清单')
  await todos.execute('tc-4', { action: 'set', items: [{ text: 'run', status: 'running' }, { text: 'wait', status: 'blocked' }] }, signal, undefined, { cwd: 'C:/w' })
  assert.deepEqual(todoCalls[2].params.items, [{ text: 'run', status: 'running' }, { text: 'wait', status: 'blocked' }], 'items.status 原样传给宿主校验')
  await todos.execute('tc-5', { items: [], advance: true, done: [], start: null }, signal, undefined, { cwd: 'C:/w' })
  assert.deepEqual(todoCalls[3].params, { action: 'update', advance: true, operationId: 'tc-5' }, '多填的空参数不带给宿主')
  await todos.execute('tc-6', { done: [2, 3], start: 5 }, signal, undefined, { cwd: 'C:/w' })
  assert.deepEqual(todoCalls[4].params, { action: 'update', done: [2, 3], start: 5, operationId: 'tc-6' })
  await todos.execute('tc-7', { action: 'complete', index: 2 }, signal, undefined, { cwd: 'C:/w' })
  assert.deepEqual(todoCalls[5].params, { action: 'complete', index: 2, operationId: 'tc-7' }, '旧会话里的 action 写法照旧认')
  const receipt = (list, skipped = []) => guide.todosResult({ ok: true, data: { revision: 3, todos: list, skipped } }).content[0].text
  const step = (text, status) => ({ text, done: status === 'done', status })
  assert.equal(receipt([step('a', 'pending'), step('b', 'done'), step('c', 'running')], [1]), 'Step 3 of 3 in progress: c. Not marked done: 1.', '跳过的写在回执里')
  assert.equal(receipt([step('a', 'done'), step('b', 'done')]), 'All 2 steps done.')
  assert.equal(receipt([step('a', 'done'), step('b', 'pending')]), '1 of 2 steps done, none in progress.')
  assert.equal(receipt([]), 'To-do list cleared.')
  await todos.execute('tc-8', { items: ['a', 'b'], scope: '进入收尾' }, signal, undefined, { cwd: 'C:/w' })
  assert.deepEqual(todoCalls[6].params, { action: 'update', items: ['a', 'b'], scope: '进入收尾', operationId: 'tc-8' }, '计划标题随清单带给宿主')
  await todos.execute('tc-9', { action: 'advance', scope: '进入收尾', done: [1, 2], start: 4 }, signal, undefined, { cwd: 'C:/w' })
  assert.deepEqual(todoCalls[7].params, { action: 'update', scope: '进入收尾', advance: true, done: [1, 2], start: 4, operationId: 'tc-9' }, '旧的 action: advance 转成新写法')
  await todos.execute('tc-10', { action: 'set', scope: '旧写法', items: [{ text: 'a' }] }, signal, undefined, { cwd: 'C:/w' })
  assert.equal(todoCalls[8].params.scope, '旧写法', '旧写法里的标题不丢')
  assert.equal(guide.todosResult({ ok: true, data: { revision: 4, scope: '标题', todos: [step('a', 'running')] } }).details.scope, '标题', '标题进回执明细，界面靠它显示')
  const statusFail = guide.todosResult({ ok: false, error: 'index out of range', data: { todos: [{ text: 'run', done: false, status: 'running' }] } })
  assert.match(statusFail.content[0].text, /\[>\] 1\. run \(in progress\)/, '失败回执也保留 running')
  const todoFail = guide.todosResult({ ok: false, error: 'index out of range', data: { todos: [{ text: 'x', done: false }] } })
  assert.match(todos.description, /`items`.*once.*`advance`.*same message.*final reply ticks the last step.*`done`.*`start`.*1-based/)
  assert.equal(todos.parameters.properties.items.maxItems, 20)
  assert.equal(todos.parameters.properties.items.items.maxLength, undefined)
  assert.equal(todoFail.isError, true)
  assert.match(todoFail.content[0].text, /\[ \] 1\. x/)

  assert.equal(guide.CAPABILITY_GUIDE, guide.capabilityGuide(false))
  const withTools = guide.capabilityGuide(true)
  assert.match(withTools, /track steps with `todos`/)
  assert.doesNotMatch(withTools, /yan tasks apply|- question: |- tasks: |web search, page text/, '已有对应工具的命令组不在清单里重复')
  assert.match(withTools, /^- search: library docs \(`yan search docs --library <name> --query-text "\.\.\."`\)$/m, '文档查询只走命令行，清单里留一行指路')
  assert.match(guide.CAPABILITY_GUIDE, /yan tasks apply/)
  assert.match(guide.CAPABILITY_GUIDE, /- search: web search, page text, library docs/, '没有联网工具时清单保留 search 组')
  assert.match(guide.environmentGuide(new Date(2026, 9, 26), 'win32', undefined), /Git Bash.*edit\/write.*Python text writes turn \\n into \\r\\n/)
  assert.match(question.TOOL_GUIDANCE, /`question` tool/)
  assert.match(question.CLI_GUIDANCE, /yan question ask/)

  const registered = []
  const hooks = {}
  const pi = { registerTool: (definition) => registered.push(definition), on: (name, fn) => { hooks[name] = fn } }
  const saved = { ...process.env }
  Object.assign(process.env, env)
  try {
    question.default(pi)
    guide.default(pi)
  } finally {
    for (const key of Object.keys(env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
  }
  assert.deepEqual(registered.map((definition) => definition.name), ['question', 'todos', 'timer', 'web_search', 'web_fetch'], '主会话不注册 web_docs，文档查询走 yan search docs')
  for (const definition of registered) {
    assert.equal(typeof definition.execute, 'function')
    assert.equal(definition.parameters.type, 'object')
  }

  const phoneRegistered = []
  const savedEnv = { ...process.env }
  Object.assign(process.env, env)
  try {
    phone.default({ registerTool: (definition) => phoneRegistered.push(definition) })
  } finally {
    for (const key of Object.keys(env)) if (!(key in savedEnv)) delete process.env[key]
    Object.assign(process.env, savedEnv)
  }
  assert.deepEqual(phoneRegistered.map((definition) => definition.name), ['phone_devices', 'phone_ui', 'phone_screen', 'phone_apps', 'phone_launch', 'phone_tap', 'phone_swipe', 'phone_type', 'phone_key'])
  assert.ok(phoneRegistered.every((definition) => definition.exposure === 'deferred'), 'phone 工具全部按需加载，不进固定前缀')
  const noHost = []
  const hostKeys = ['YAN_RUNNER_ID', 'YAN_CLI_URL', 'YAN_CLI_TOKEN', 'YAN_SESSION_ID', 'YAN_PROJECT_ID']
  const hostEnv = Object.fromEntries(hostKeys.filter((key) => key in process.env).map((key) => [key, process.env[key]]))
  for (const key of hostKeys) delete process.env[key]
  try {
    phone.default({ registerTool: (definition) => noHost.push(definition) })
  } finally {
    Object.assign(process.env, hostEnv)
  }
  assert.equal(noHost.length, 0, '没有宿主入口（如子代理）不注册 phone 工具')
  const phoneCalls = []
  const phoneTap = phone.createPhoneTools(async (input) => { phoneCalls.push(input); return { ok: true, summary: { kind: 'phone', action: 'tap', elements: 'e1 ...' } } }).find((definition) => definition.name === 'phone_tap')
  const tapped = await phoneTap.execute('tc-p', { ref: 'e12', quiet: true }, signal, undefined, { cwd: 'C:/w' })
  assert.deepEqual([phoneCalls[0].command, phoneCalls[0].params, phoneCalls[0].toolCallId], ['phone.tap', { ref: 'e12', quiet: true }, 'tc-p'], '工具直接走主进程现有的 phone.* 命令')
  assert.match(tapped.content[0].text, /"action":"tap"/)
  assert.equal(phone.phoneResult({ ok: false, error: 'adb 没找到设备' }).isError, true)
  {
    const { existsSync, writeFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const { selectedPiRuntime } = await import('./lib/pi-runtime-location.mjs')
    const prevArgv = process.argv[1]
    const pngPath = join(dir, 'phone-screen.png')
    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    writeFileSync(pngPath, tinyPng)
    const piCli = join(selectedPiRuntime(resolve('resources/pi-runtime')), 'dist', 'bundle', 'cli.js')
    try {
      process.argv[1] = piCli
      const phoneScreen = phone.createPhoneTools(async () => ({
        ok: true,
        summary: { kind: 'phone', action: 'screen', path: pngPath, width: 1, height: 1, hint: 'old hint' },
        data: { path: pngPath, width: 1, height: 1 }
      })).find((definition) => definition.name === 'phone_screen')
      const textOnlyShot = await phoneScreen.execute('tc-ps2', {}, signal, undefined, { cwd: dir, model: { input: ['text'] } })
      assert.ok(!textOnlyShot.content.some((part) => part.type === 'image'), 'phone_screen 对纯文本模型不附图，保留路径')
      // 附图要用 pi 自带的图片缩放；云端轻量检查不装 pi 运行时
      if (!existsSync(piCli)) reportSkip('phone_screen 附图：缺少随包 pi 运行时（先运行 npm run vendor:pi），跳过')
      else {
        const visionShot = await phoneScreen.execute('tc-ps1', {}, signal, undefined, { cwd: dir, model: { input: ['text', 'image'] } })
        assert.ok(visionShot.content.some((part) => part.type === 'image' && part.mimeType === 'image/png' && typeof part.data === 'string' && part.data.length > 0), 'phone_screen 对支持视觉的模型直接附图')
        assert.match(visionShot.content[0].text, /同一像素系/, '没有缩小时坐标可直接使用')
        const { deflateSync, crc32 } = await import('node:zlib')
        const chunk = (type, data) => {
          const body = Buffer.concat([Buffer.from(type), data])
          const size = Buffer.alloc(4), crc = Buffer.alloc(4)
          size.writeUInt32BE(data.length)
          crc.writeUInt32BE(crc32(body))
          return Buffer.concat([size, body, crc])
        }
        const ihdr = Buffer.from([0, 0, 4, 176, 0, 0, 9, 96, 8, 0, 0, 0, 0]) // 1200x2400 灰度
        writeFileSync(pngPath, Buffer.concat([tinyPng.subarray(0, 8), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(1201 * 2400))), chunk('IEND', Buffer.alloc(0))]))
        const scaledShot = await phoneScreen.execute('tc-ps3', {}, signal, undefined, { cwd: dir, model: { input: ['text', 'image'] } })
        assert.match(scaledShot.content[0].text, /附图已缩小.*Multiply coordinates by 1\.20/s, '高屏截图缩小后提示先换算坐标')
        assert.doesNotMatch(scaledShot.content[0].text, /同一像素系/, '缩小后不再说坐标一致')
      }
    } finally {
      process.argv[1] = prevArgv
    }
  }
  const withPhoneTools = guide.capabilityGuide(true, { phoneTools: true })
  assert.match(withPhoneTools, /^- phone: Android phone .*`tool_search` "phone"/m)
  assert.doesNotMatch(withPhoneTools, /over adb/)
  assert.match(guide.capabilityGuide(true), /- phone: Android phone over adb/, '没有 tool_search 时保留 yan phone 的说明')

  // 催办和收尾提醒都已去掉：提问与能力指引不再往请求里追加任何提醒
  assert.equal(hooks.before_provider_request, undefined, '提问与能力指引不注册 before_provider_request')
  assert.equal(hooks.message_end, undefined, '提问与能力指引不跟踪回合')


  const sizes = registered.map((definition) => JSON.stringify({ name: definition.name, description: definition.description, parameters: definition.parameters }).length)
  const removed = guide.CAPABILITY_GUIDE.length - withTools.length + (question.CLI_GUIDANCE.length - question.TOOL_GUIDANCE.length)
  console.log(`host tools ok (tool definitions ${sizes.join(' + ')} chars ≈ ${Math.round(sizes.reduce((a, b) => a + b, 0) / 4)} tokens; guide text change ${-removed} chars)`)
})

import { runSuite } from './lib/test-suite.mjs'

const HOST_ENV_KEYS = ['YAN_RUNNER_ID', 'YAN_CLI_URL', 'YAN_CLI_TOKEN', 'YAN_SESSION_ID', 'YAN_PROJECT_ID']

export async function runQuestionTests(ok) {
  const saved = Object.fromEntries(HOST_ENV_KEYS.map((key) => [key, process.env[key]]))
  for (const key of HOST_ENV_KEYS) delete process.env[key]
  try {
    await runWithoutHost(ok)
  } finally {
    for (const key of HOST_ENV_KEYS) if (saved[key] !== undefined) process.env[key] = saved[key]
  }
}

async function runWithoutHost(ok) {
  const mod = await import(new URL('../resources/pi-extensions/question.js', import.meta.url))
  const factory = mod.default
  ok(typeof factory === 'function', 'question.js 默认导出扩展工厂函数')

  const schema = mod.createQuestionTool().parameters.properties
  const fields = schema.fields.items.properties
  const option = schema.options.items.properties
  ok(schema.question.maxLength === 4000 && option.label.maxLength === 60 && option.description.maxLength === 120 && option.preview.maxLength === 2000, '问题、选项、说明与示意图的长度上限写入工具 schema')
  ok(fields.name.maxLength === 40 && fields.label.maxLength === 200 && fields.options.items.properties.label.maxLength === 60, '表单字段名、标签与选项的长度上限写入工具 schema')
  const prepared = mod.createQuestionTool().prepareArguments({ question: 'Q', options: ['A', { label: 'B', recommended: true }], fields: [{ name: 'x', label: 'X', kind: 'choice', options: ['1', '2'] }, { name: 'n', label: 'N', kind: 'number' }] })
  ok(prepared.options[0].label === 'A' && prepared.options[1].recommended === true && prepared.fields[0].options[1].label === '2' && !('options' in prepared.fields[1]), '纯文字选项先转成对象，不被参数校验拦下')
  ok(/Settle technical trade-offs yourself/.test(mod.TOOL_GUIDANCE) && /Settle technical trade-offs yourself/.test(mod.CLI_GUIDANCE), '技术取舍由模型自己定，不抛给用户')

  const handlers = {}
  let registerCalls = 0
  factory({
    on: (evt, handler) => {
      handlers[evt] = handler
    },
    registerTool: () => {
      registerCalls += 1
    }
  })

  ok(registerCalls === 0, '没有宿主能力端点时不注册 question 工具，提示回退到 yan question ask')
  ok(typeof handlers.before_agent_start === 'function', '仍保留提问提示钩子')

  const std = handlers.before_agent_start({ systemPrompt: 'BASE' })
  ok(
    typeof std?.systemPrompt === 'string' &&
      std.systemPrompt.includes('BASE') &&
      /Ask only about/.test(std.systemPrompt) &&
      /yan question ask/.test(std.systemPrompt),
    '系统提示指引模型调用 yan question ask'
  )
  ok(
    /at most 6 concrete options/.test(std?.systemPrompt ?? '') && schema.options.maxItems === 6,
    '提示词和参数把选项上限写成 6（与宿主硬校验同口径）'
  )
  ok(/material ambiguity unresolved by context or files/.test(std?.systemPrompt ?? '') && !/frequency/i.test(std?.systemPrompt ?? ''), '只问上下文和文件无法解决的关键歧义')

  const sections = {}
  const sectioned = handlers.before_agent_start({ systemPrompt: 'BASE', systemPromptOptions: { sections } })
  ok(sectioned === undefined && /yan question ask/.test(sections.inkstone_question ?? ''), '有具名分区时只写分区、不返回整段提示')
}

await runSuite(import.meta.url, async (ok) => {
  await runQuestionTests(ok)
})

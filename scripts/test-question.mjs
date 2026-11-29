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
  ok(schema.question.maxLength === 4000 && schema.options.items.maxLength === 500, '问题与普通选项的长度上限写入工具 schema')
  ok(fields.name.maxLength === 40 && fields.label.maxLength === 200 && fields.options.items.maxLength === 80, '表单字段名、标签与选项的长度上限写入工具 schema')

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
      /Ask the user only when/.test(std.systemPrompt) &&
      /yan question ask/.test(std.systemPrompt),
    '系统提示指引模型调用 yan question ask'
  )
  ok(
    /at most 3 concrete options/.test(std?.systemPrompt ?? ''),
    '提示词把选项上限写成 3（与宿主硬校验同口径）'
  )
  ok(/reasonable readings of the request differ materially/.test(std?.systemPrompt ?? '') && !/frequency/i.test(std?.systemPrompt ?? ''), '提问时机写成「可能偏离预期或没理解才问」，不再提已删除的频率设置')

  const sections = {}
  const sectioned = handlers.before_agent_start({ systemPrompt: 'BASE', systemPromptOptions: { sections } })
  ok(sectioned === undefined && /yan question ask/.test(sections.inkstone_question ?? ''), '有具名分区时只写分区、不返回整段提示')
}

await runSuite(import.meta.url, async (ok) => {
  await runQuestionTests(ok)
})

import './lib/test-isolate.mjs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createQuestionTool } from '../resources/pi-extensions/question.js'
import { capabilityGuide, createTodosTool, VISUAL_ANSWER_GUIDE } from '../resources/pi-extensions/capability-guide.js'
import { createMemoryTool } from '../resources/pi-extensions/memory.js'
import { createWebTools } from '../resources/pi-extensions/web-tools.js'
import readOnlyTools from '../resources/pi-extensions/readonly-tools.js'
import { runSuite } from './lib/test-suite.mjs'

export async function runPromptSkillContractTests(ok) {
  const match = (value, pattern, label) => ok(pattern.test(value), label)
  const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
  const question = createQuestionTool(async request => ({ ok: true, data: { question: request.params.question, answer: 'A' } }))
  const memory = createMemoryTool()
  const web = createWebTools().find((tool) => tool.name === 'web_fetch')
  const rules = [
    [question.description, /only secret fields/i, '私密值只能填密文框'],
    [memory.promptGuidelines.join(' '), /explicitly (states|stated)/, '只记录用户明确表达的偏好'],
    [web.description, /no login state.*private IPs.*URL creds/i, '无登录态且拒绝内网与网址凭据'],
    [web.parameters.properties.via.description, /local.*never.*paid.*Firecrawl.*DeepSeek/i, '本地不付费，缺省可回退到配置的服务'],
    [VISUAL_ANSWER_GUIDE, /cite sources for all numbers/, '每个数字都要有来源'],
    ...[true, false].map((tools) => [capabilityGuide(tools), /remote Windows UI, never local computer tools/, '远端桌面禁用本机控制'])
  ]
  const missing = rules.filter(([value, pattern]) => !pattern.test(value)).map(([, , label]) => label)
  ok(!missing.length, '随包扩展生成的工具与提示词保留约束：' + missing.join('、'))
  const fields = question.parameters.properties.fields.items.properties
  ok(!question.parameters.properties.fields.items.required.includes('options'), '文本字段不被 schema 强制要求 options')
  const answered = await question.execute('q1', { question: 'Pick one', fields: [{ name: 'note', label: 'Note', kind: 'text' }] })
  ok(answered.details.answer === 'A', 'question execute 使用注入宿主 fixture')
  const cancelled = await createQuestionTool(async () => ({ ok: true, data: { answer: null, cancelled: true } })).execute('q2', {})
  match(cancelled.content[0].text, /Do not guess/i, '提问无答复不猜测')
  let request
  const todos = createTodosTool(async input => { request = input; return { ok: true, data: { action: 'set', revision: 1, todos: input.params.items } } })
  const result = await todos.execute('todo-fixture', { action: 'set', items: [{ text: 'Check', done: false }] }, undefined, undefined, { cwd: '/fixture' })
  ok(request.command === 'tasks.apply' && request.params.operationId === 'todo-fixture' && result.details.todos.length === 1, 'todos execute 保留幂等 ID 与宿主结果')
  const guide = await read('resources/pi-extensions/capability-guide.js')
  match(guide, /Before modifying one, copy it to a new backup path unless its current version is committed to Git/, '常驻说明保留办公文件修改前备份')
  const cli = await read('resources/yan-cli/yan.mjs')
  match(cli, /allowed 为 true 才继续/, 'CLI consent 必须检查 allowed')
  match(cli, /不保证弹出确认框.*不能代替用户明确要求的事前询问/, 'CLI consent 不替代显式询问')
  const tools = new Map()
  readOnlyTools({ registerTool: tool => tools.set(tool.name, tool) })
  const search = tools.get('web_search')
  const fetchPage = tools.get('web_fetch')
  ok(Object.keys(search.parameters.properties).join(',') === 'query,queries,recent,site,language,limit', '搜索只暴露常用参数，其余留给 yan search 命令')
  ok(fetchPage.parameters.properties.refresh.type === 'boolean', '只读正文暴露刷新选项')
  await mkdir(resolve('.tmp'), { recursive: true })
  const fixture = await mkdtemp(resolve('.tmp/prompt-skill-fixture-'))
  const envKeys = ['YAN_CLI_URL', 'YAN_CLI_TOKEN', 'YAN_PROJECT_ID', 'YAN_SESSION_ID']
  const env = envKeys.map(key => process.env[key])
  const originalFetch = globalThis.fetch
  let hostRequest
  try {
    const resultFile = resolve(fixture, 'result.json')
    await writeFile(resultFile, JSON.stringify({ data: { items: [{ title: 'Fixture', url: 'https://example.com/', source: 'deepseek', published: '2026-10-24', snippet: 'short', summary: 'Long model summary', quality: { provider: 'deepseek', rerank_score: 2, authority: 3 } }] } }))
    for (const key of envKeys) process.env[key] = 'fixture'
    process.env.YAN_CLI_URL = 'http://fixture.invalid/'
    globalThis.fetch = async (_url, options) => {
      hostRequest = JSON.parse(options.body)
      return { json: async () => ({ ok: true, resultFile, summary: {} }) }
    }
    const output = await search.execute('search-fixture', { query: 'fixture', refresh: true, withContent: true })
    ok(hostRequest.command === 'search.query' && hostRequest.params.refresh && hostRequest.params.withContent, '只读搜索把新增参数传给宿主')
    match(output.content[0].text, /Long model summary.*Provider-specific quality/s, '模型读到长摘要和带来源的质量数据')
    match(output.content[0].text, /deepseek.*2026-10-24/s, '模型读到供应商与发布日期')
    await fetchPage.execute('fetch-fixture', { url: 'https://example.com/', refresh: true, maxChars: 1000 })
    ok(hostRequest.command === 'search.fetch' && hostRequest.params.refresh && hostRequest.params.maxChars === 1000, '只读正文把刷新与字数传给宿主')
  } finally {
    globalThis.fetch = originalFetch
    for (const [index, key] of envKeys.entries()) {
      if (env[index] === undefined) delete process.env[key]
      else process.env[key] = env[index]
    }
    await rm(fixture, { recursive: true, force: true })
  }
}

await runSuite(import.meta.url, async (ok) => {
  await runPromptSkillContractTests(ok)
})

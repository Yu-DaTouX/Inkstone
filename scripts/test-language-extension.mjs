import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  await runLanguageExtensionTests(ok, await import('../resources/pi-extensions/language.js'))
})

export async function runLanguageExtensionTests(ok, mod) {
  const { LANGUAGE_RULE, default: extension } = mod

  ok(/project language.*AGENTS\.md.*if unset.*user's latest own prose/.test(LANGUAGE_RULE), '项目语言优先，其次跟随最近用户原话', LANGUAGE_RULE)
  ok(/Ignore notices, summaries, attachments and tool\/assistant text/.test(LANGUAGE_RULE), '助手旧文案和宿主内容不改变沟通语言', LANGUAGE_RULE)
  ok(/replies, progress, questions, labels and command descriptions/i.test(LANGUAGE_RULE) && !/reasoning|thinking/i.test(LANGUAGE_RULE), '覆盖用户可见文案，不要求思考过程的语言', LANGUAGE_RULE)
  ok(/Honor requested output languages.*Preserve names, code, commands, paths, identifiers and quotes/.test(LANGUAGE_RULE), '尊重交付物语言、称谓和原文', LANGUAGE_RULE)

  const handlers = {}
  extension({ on: (name, fn) => (handlers[name] = fn) })
  ok(typeof handlers.before_agent_start === 'function', '扩展注册了 before_agent_start')

  const run = (base) => handlers.before_agent_start({ type: 'before_agent_start', systemPrompt: base }, {})
  ok(run('BASE')?.systemPrompt === `BASE\n\n${LANGUAGE_RULE}`, '追加在已有系统提示之后（不覆盖原提示）')
  ok(run('')?.systemPrompt === LANGUAGE_RULE, '没有原提示时也能注入')

  const sections = {}
  const sectioned = handlers.before_agent_start({ type: 'before_agent_start', systemPrompt: 'BASE', systemPromptOptions: { sections } }, {})
  ok(sectioned === undefined && sections.inkstone_language === LANGUAGE_RULE, '有具名分区时只写分区、不返回整段提示')

  ok(handlers.before_provider_request === undefined && handlers.message_end === undefined, '语言只写系统提示，不跟踪思考、不追加漂移提醒')
}

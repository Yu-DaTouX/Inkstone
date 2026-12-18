import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { fastModeSupported, fastModeFromEnv, fastModeEnv, activeSpeed, savedSpeed } = await compile('src/shared/fast-mode.ts')

  for (const mode of [true, false, 'ultrafast']) {
    ok(fastModeFromEnv(fastModeEnv(mode)) === mode, `速度环境变量往返 ${mode}`)
    ok(savedSpeed(mode) === (mode || undefined), `保留有效速度设置 ${mode}`)
  }
  ok(savedSpeed('true') === undefined && savedSpeed('fast') === undefined, '无效设置不能启用付费档位')
  ok(activeSpeed('ultrafast', false) === 'standard', '未确认极速时不擅自改发快速')
  ok(activeSpeed('ultrafast', true) === 'ultrafast' && activeSpeed(true, true) === 'fast', '极速与旧版快速分别生效')
  const codex = (id) => ({ provider: 'openai-codex', api: 'openai-codex-responses', id })
  for (const id of ['gpt-6-luna', 'gpt-6-sol', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra']) {
    ok(fastModeSupported(codex(id)), `${id} 支持快速`)
  }
  for (const id of ['gpt-5.5', 'gpt-6-nano', 'gpt-6.1-solar', 'codex-mini']) {
    ok(!fastModeSupported(codex(id)), `${id} 不支持快速`)
  }
  ok(!fastModeSupported({ provider: 'openai', api: 'openai-responses', id: 'gpt-6-luna' }), 'API Key 的 openai 不走订阅快速')
  ok(!fastModeSupported({ provider: 'anthropic', api: 'anthropic-messages', id: 'claude-opus-5-5' }), 'Claude 不做')
})

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createJiti } from 'jiti'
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
  for (const id of ['gpt-6-luna', 'gpt-6-sol', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6.3-astra']) {
    ok(fastModeSupported(codex(id)), `${id} 支持快速`)
  }
  for (const id of ['gpt-5.5', 'gpt-6-nano', 'gpt-6.1-solar', 'codex-mini']) {
    ok(!fastModeSupported(codex(id)), `${id} 不支持快速`)
  }
  ok(!fastModeSupported({ provider: 'openai', api: 'openai-responses', id: 'gpt-6-luna' }), 'API Key 的 openai 不走订阅快速')
  ok(!fastModeSupported({ provider: 'anthropic', api: 'anthropic-messages', id: 'claude-opus-5-5' }), 'Claude 不做')

  // 验证记住新会话默认速度且不影响其他已有会话
  const dir = await mkdtemp(join(tmpdir(), 'yan-speed-default-'))
  process.env.YAN_DATA_DIR = dir
  try {
    const jiti = createJiti(import.meta.url)
    const { setSessionSpeed, applyDefaultSessionSpeed } = await jiti.import('../src/main/session-speed.ts')
    const { getSettings } = await jiti.import('../src/main/settings.ts')
    const applied = []
    const makeAgent = (sessionId, model) => ({
      getState: () => ({ sessionId, model }),
      setProviderConfig: async ({ fastMode }) => { applied.push([sessionId, fastMode]); return { ok: true } }
    })

    const oldAgent = makeAgent('sess-old', codex('gpt-6.3-astra'))
    await setSessionSpeed('sess-old', true, oldAgent)
    let s = await getSettings()
    ok(s.defaultSessionSpeed === true, '切换会话速度后记住为新会话默认速度')
    ok(s.sessionSpeeds?.['sess-old'] === true, '原会话速度已保存')

    const pushed = []
    const newAgent = makeAgent('sess-new', codex('gpt-6.3-astra'))
    const didApply = await applyDefaultSessionSpeed(newAgent, (msg) => pushed.push(msg))
    ok(didApply === true, '新建支持快速模式的会话自动应用默认速度')
    ok(applied.at(-1)?.[0] === 'sess-new' && applied.at(-1)?.[1] === true, '新会话 RPC 收到默认快速模式')
    ok(pushed.at(-1)?.ch === 'fast-mode' && pushed.at(-1)?.payload?.sessionId === 'sess-new', '新会话同步推送 fast-mode 给前端')

    const claudeAgent = makeAgent('sess-claude', { provider: 'anthropic', id: 'claude-opus-5-5' })
    ok((await applyDefaultSessionSpeed(claudeAgent)) === false, '不支持快速模式的模型不应用默认速度')

    await setSessionSpeed('sess-new', false, newAgent)
    s = await getSettings()
    ok(s.defaultSessionSpeed === undefined, '切回标准速度后新会话默认回到标准')
    ok(s.sessionSpeeds?.['sess-old'] === true, '修改新会话速度不影响已有旧会话')
    ok(s.sessionSpeeds?.['sess-new'] === undefined, '标准速度从 sessionSpeeds 清理')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

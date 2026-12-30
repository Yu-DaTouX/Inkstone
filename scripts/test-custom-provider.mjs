import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  await runCustomProviderTests(ok, await compile('src/shared/custom-provider.ts', { platform: 'neutral' }))
  await runTestCustomProviderF6Tests(ok, compile)
})

async function runTestCustomProviderF6Tests(ok, compile) {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'yan-test-cp-f6-'))
  const prevPiDir = process.env.YAN_PI_DIR
  const prevDataDir = process.env.YAN_DATA_DIR
  const prevReadonly = process.env.YAN_RESTORED_READONLY
  const realFetch = globalThis.fetch
  process.env.YAN_PI_DIR = dir
  process.env.YAN_DATA_DIR = dir
  try {
    writeFileSync(
      join(dir, 'models.json'),
      JSON.stringify({
        providers: {
          'yan-demo': {
            api: 'google-generative-ai',
            baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
            apiKey: 'AIzaSyTestSecretKey12345678901234567890',
            models: [{ id: 'gemini-demo' }]
          }
        }
      })
    )
    const cp = await compile('src/main/custom-providers.ts')

    // 1. billable 失败错误文本脱敏
    const fakePi = join(dir, 'fake-pi.cjs')
    writeFileSync(
      fakePi,
      'process.stderr.write("Request failed: https://generativelanguage.googleapis.com/v1beta/models?key=AIzaSySecret1234567890123456789012345 Bearer sk-proj-secret12345678901234567890\\n"); process.exit(1);\n'
    )
    const billRes = await cp.testCustomProviderBillable({ id: 'yan-demo', modelId: 'gemini-demo', piBin: fakePi })
    ok(!billRes.ok, 'billable 失败返回 ok: false')
    ok(
      !billRes.message.includes('AIzaSySecret') && !billRes.message.includes('sk-proj-secret'),
      'billable 返回给界面的错误文本已脱敏',
      billRes.message
    )

    // 2. endpoint 失败错误文本脱敏
    globalThis.fetch = async () => {
      throw new Error('fetch failed for https://api.example.com/v1/models?api_key=sk-secret-999999999999999999')
    }
    const endRes = await cp.testCustomProviderEndpoint('yan-demo')
    ok(!endRes.ok, 'endpoint 失败返回 ok: false')
    ok(!endRes.message.includes('sk-secret-999999999999999999'), 'endpoint 返回给界面的错误文本已脱敏', endRes.message)

    // 3. yan:testCustomProvider 严格校验 mode（非 endpoint/billable 不误走计费路径）
    let billableCalls = 0
    const stubPlugin = {
      name: 'auth-ipc-f6-stub',
      setup(b) {
        b.onResolve({ filter: /^\.\.\/custom-providers$/ }, () => ({ path: 'cp-stub', namespace: 'f6' }))
        b.onResolve({ filter: /^\.\.\/settings$/ }, () => ({ path: 'settings-stub', namespace: 'f6' }))
        b.onResolve({ filter: /^\.\.\/protocol$/ }, () => ({ path: 'proto-stub', namespace: 'f6' }))
        b.onResolve({ filter: /^\.\.\/portable-unlock-window$/ }, () => ({ path: 'unlock-stub', namespace: 'f6' }))
        b.onLoad({ filter: /.*/, namespace: 'f6' }, ({ path }) => ({
          contents: path === 'cp-stub'
            ? `
              export const addLocalModel = async () => ({ ok: true })
              export const discoverCustomProviderModels = async () => ({ ok: true, models: [], message: '' })
              export const listCustomProviders = async () => []
              export const removeCustomProvider = async () => ({ ok: true })
              export const removeLocalModel = async () => ({ ok: true })
              export const saveCustomProvider = async () => ({ ok: true })
              export const syncCustomProviderModels = async () => ({ ok: true })
              export const testCustomProviderEndpoint = async () => ({ ok: true, mode: 'endpoint', ms: 1, message: 'ok' })
              export const testCustomProviderBillable = async () => { globalThis.__f6BillableCalls++; return { ok: true, mode: 'billable', ms: 1, message: 'ok' } }
            `
            : path === 'settings-stub'
            ? 'export const getSettings = async () => ({}); export const updateSettings = async () => ({})'
            : path === 'unlock-stub'
            ? 'export const promptPortablePassphrase = async () => null; export const setPortablePasswordLater = async () => ({ ok: false })'
            : 'export const resolvePi = () => ({ args: ["pi"] })'
        }))
      }
    }
    globalThis.__f6BillableCalls = 0
    const { registerAuthIpc } = await compile('src/main/ipc/auth-ipc.ts', { electron: true, plugins: [stubPlugin] })
    const handlers = new Map()
    registerAuthIpc({ handle: (ch, fn) => handlers.set(ch, fn) }, {
      window: () => null,
      restartAgent: async () => undefined,
      push: () => undefined,
      refreshQuota: () => undefined
    })
    const testProvider = handlers.get('yan:testCustomProvider')
    const badMode1 = await testProvider('yan-demo', undefined, 'gemini-demo')
    const badMode2 = await testProvider('yan-demo', 'invalid-mode', 'gemini-demo')
    billableCalls = globalThis.__f6BillableCalls
    ok(!badMode1.ok && !badMode2.ok && billableCalls === 0, '非法 mode 拒绝执行且不误走计费路径', { badMode1, badMode2, billableCalls })

    process.env.YAN_RESTORED_READONLY = '1'
    const roBillable = await testProvider('yan-demo', 'billable', 'gemini-demo')
    ok(!roBillable.ok && globalThis.__f6BillableCalls === 0, '只读恢复模式下 billable 测试被拒绝')
    delete globalThis.__f6BillableCalls
  } finally {
    globalThis.fetch = realFetch
    if (prevPiDir === undefined) delete process.env.YAN_PI_DIR
    else process.env.YAN_PI_DIR = prevPiDir
    if (prevDataDir === undefined) delete process.env.YAN_DATA_DIR
    else process.env.YAN_DATA_DIR = prevDataDir
    if (prevReadonly === undefined) delete process.env.YAN_RESTORED_READONLY
    else process.env.YAN_RESTORED_READONLY = prevReadonly
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function runCustomProviderTests(ok, mod) {
  const {
    validateCustomProvider,
    readCustomProviders,
    mergeCustomProviders,
    modelsWriteRisk,
    isYanProviderId,
    validateBaseUrl,
    hasExecutablePrefix,
    CUSTOM_API_CHOICES,
    PI_API_IDS,
    newDiscoveredModels
  } = mod

  {
    const current = [{ id: 'a', name: '手填 A' }, { id: 'b' }]
    const added = newDiscoveredModels(current, [{ id: 'a', name: '端点 A' }, { id: ' c ' }, { id: 'c' }, { id: '!rm' }, { id: '' }, { id: 'd', reasoning: true }])
    ok(JSON.stringify(added.map((m) => m.id)) === '["c","d"]', '同步只追加新模型，去重并跳过空 ID 与 ! 开头', JSON.stringify(added))
    ok(added[1].reasoning === true, '新模型保留端点推断的能力')
    ok(current[0].name === '手填 A' && current.length === 2, '已有模型不被改动')
    ok(newDiscoveredModels(current, [{ id: 'b' }]).length === 0, '无新增时返回空')
  }

  ok(
    CUSTOM_API_CHOICES.every((choice) => PI_API_IDS.includes(choice.id)),
    '通用表单里的协议都在 pi 的 api ID 集合内'
  )
  ok(
    !CUSTOM_API_CHOICES.some((choice) => choice.id === 'google-vertex' || choice.id === 'bedrock-converse-stream'),
    '需要项目/区域/凭证的协议不出现在通用表单里'
  )

  ok(isYanProviderId('yan-my-api') === true, 'yan- 前缀的 id 合法')
  ok(isYanProviderId('openai') === false, '非 yan- 前缀不属于砚（不碰用户的 provider）')
  ok(isYanProviderId('yan-') === false, '空前缀不合法')
  ok(isYanProviderId('yan-Bad') === false, '大写不合法')
  ok(hasExecutablePrefix('!curl secret') === true, '! 开头的可执行字符串被识别')
  ok(hasExecutablePrefix('sk-abc') === false, '普通 key 不算可执行字符串')

  ok(validateBaseUrl('https://api.example.com/v1') === null, 'https 合法')
  ok(validateBaseUrl('http://127.0.0.1:8080/v1') === null, '本地 http 合法')
  ok(typeof validateBaseUrl('ftp://x') === 'string', '非 http(s) 协议被拒')
  ok(typeof validateBaseUrl('https://user:pw@api.example.com/v1') === 'string', 'Base URL 内嵌账号密码被拒')
  ok(typeof validateBaseUrl('not a url') === 'string', '不是 URL 被拒')
  ok(typeof validateBaseUrl('!curl evil') === 'string', '! 开头的 URL 被拒')
  ok(typeof validateBaseUrl('') === 'string', '空 URL 被拒')

  const good = validateCustomProvider({
    id: 'yan-demo',
    api: 'openai-completions',
    baseUrl: 'https://api.example.com/v1',
    models: [{ id: 'demo-1', name: 'Demo', contextWindow: 128000, maxTokens: 8192, reasoning: true, input: ['text', 'image'] }],
    apiKey: 'sk-demo'
  })
  ok(good.ok === true, '完整表单通过校验', JSON.stringify(good.errors))
  ok(good.value?.models[0].contextWindow === 128000, 'context window 被保留')
  ok(good.value?.models[0].reasoning === true, '推理能力被保留')

  const noModels = validateCustomProvider({
    id: 'yan-demo',
    api: 'openai-completions',
    baseUrl: 'https://api.example.com/v1',
    models: []
  })
  ok(noModels.ok === false && noModels.errors.some((e) => e.includes('模型')), '没有模型时拒绝')

  const dupModels = validateCustomProvider({
    id: 'yan-demo',
    api: 'openai-completions',
    baseUrl: 'https://api.example.com/v1',
    models: [{ id: 'a' }, { id: 'a' }]
  })
  ok(dupModels.ok === false && dupModels.errors.some((e) => e.includes('重复')), '模型 ID 重复时拒绝')

  const badApi = validateCustomProvider({
    id: 'yan-demo',
    api: 'google-vertex',
    baseUrl: 'https://api.example.com/v1',
    models: [{ id: 'a' }]
  })
  ok(badApi.ok === false, '不在通用表单里的协议被拒（不会显示成可用选项）')

  const execKey = validateCustomProvider({
    id: 'yan-demo',
    api: 'openai-completions',
    baseUrl: 'https://api.example.com/v1',
    models: [{ id: 'a' }],
    apiKey: '!op read secret'
  })
  ok(execKey.ok === false, '! 开头的 API Key 被拒')
  ok(!execKey.value, '被拒时不产生可写盘的值')

  const execModel = validateCustomProvider({
    id: 'yan-demo',
    api: 'openai-completions',
    baseUrl: 'https://api.example.com/v1',
    models: [{ id: '!rm -rf' }]
  })
  ok(execModel.ok === false, '! 开头的模型 ID 被拒')

  const disk = {
    providers: {
      'yan-demo': {
        api: 'openai-completions',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-super-secret',
        models: [{ id: 'demo-1', name: 'Demo', contextWindow: 1000 }],
        myCustomField: 'keep-me'
      },
      openai: { apiKey: 'sk-user-owned' }
    },
    someUnknownTopLevel: 42
  }
  const views = readCustomProviders(disk)
  ok(views.length === 1 && views[0].id === 'yan-demo', '只读砚拥有的条目')
  ok(views[0].hasApiKey === true, '报告「已设置密钥」')
  ok(!JSON.stringify(views).includes('sk-super-secret'), '读回结果里没有密钥明文')
  ok(views[0].models[0].name === 'Demo', '模型字段被读出')

  const merged = mergeCustomProviders(
    disk,
    [{ id: 'yan-demo', api: 'openai-responses', baseUrl: 'https://new.example.com/v1', models: [{ id: 'demo-2' }] }],
    []
  )
  ok(merged.changed === true, '更新砚条目会被标记为有变化')
  ok(merged.next.someUnknownTopLevel === 42, '顶层未知字段原样保留')
  ok(!!(merged.next.providers).openai, '用户的其它 provider 原样保留')
  const demo = (merged.next.providers)['yan-demo']
  ok(demo.api === 'openai-responses', 'protocol 被更新')
  ok(!('apiKey' in demo), '改了服务地址又没重新输入密钥时，旧 key 不跟到新地址')
  const sameHost = mergeCustomProviders(
    disk,
    [{ id: 'yan-demo', api: 'openai-responses', baseUrl: 'https://api.example.com/v1/', models: [{ id: 'demo-2' }] }],
    []
  )
  ok((sameHost.next.providers)['yan-demo'].apiKey === 'sk-super-secret', '地址没变时沿用磁盘上的旧 key')
  ok(demo.myCustomField === 'keep-me', '条目里的未知字段也保留')

  const modelFieldsDisk = { providers: { 'yan-demo': { api: 'openai-completions', baseUrl: 'https://api.example.com/v1', models: [{ id: 'demo-1', name: 'Demo', myModelField: 'keep-me' }] } } }
  const modelFieldsKept = mergeCustomProviders(modelFieldsDisk, [
    { id: 'yan-demo', api: 'openai-completions', baseUrl: 'https://api.example.com/v1', models: [{ id: 'demo-1', name: 'Demo 改名' }] }
  ])
  const keptModel = (modelFieldsKept.next.providers)['yan-demo'].models[0]
  ok(keptModel.myModelField === 'keep-me', '同名模型里的未知字段在保存后仍保留')
  ok(keptModel.name === 'Demo 改名', '模型里改过的字段覆盖旧值')

  const clearedDisk = { providers: { 'yan-demo': { api: 'openai-completions', baseUrl: 'https://api.example.com/v1', models: [{ id: 'demo-1', name: 'Demo', reasoning: true, contextWindow: 8000, myModelField: 'keep-me' }] } } }
  const cleared = mergeCustomProviders(clearedDisk, [
    { id: 'yan-demo', api: 'openai-completions', baseUrl: 'https://api.example.com/v1', models: [{ id: 'demo-1' }] }
  ])
  const clearedModel = (cleared.next.providers)['yan-demo'].models[0]
  ok(!('reasoning' in clearedModel) && !('name' in clearedModel) && !('contextWindow' in clearedModel), '关掉推理、清空名称与上下文长度后旧值不再回来')
  ok(clearedModel.myModelField === 'keep-me', '清除字段时未知字段仍保留')
  const handDisk = { providers: { 'yan-demo': { api: 'openai-completions', baseUrl: 'https://api.example.com/v1', models: [{ id: 'demo-1', name: 'Demo', api: 'bedrock-converse-stream' }] } } }
  const hand = mergeCustomProviders(handDisk, [{ id: 'yan-demo', api: 'openai-completions', baseUrl: 'https://api.example.com/v1', models: [{ id: 'demo-1' }] }]).next.providers['yan-demo'].models[0]
  ok(hand.api === 'bedrock-converse-stream' && !('name' in hand), '界面显示不了的手写协议不当成被清空')

  const withNewKey = mergeCustomProviders(disk, [
    { id: 'yan-demo', api: 'openai-completions', baseUrl: 'https://api.example.com/v1', models: [{ id: 'demo-1' }], apiKey: 'sk-new' }
  ])
  ok((withNewKey.next.providers)['yan-demo'].apiKey === 'sk-new', '填了新密钥就覆盖')

  const removed = mergeCustomProviders(disk, [], ['yan-demo'])
  ok(!(removed.next.providers)['yan-demo'], '删除移除砚的条目')
  ok(!!(removed.next.providers).openai, '删除不动用户的 provider')
  const removedForeign = mergeCustomProviders(disk, [], ['openai'])
  ok(!!(removedForeign.next.providers).openai, '传入非 yan- 前缀的删除请求会被忽略')

  ok(readCustomProviders(null).length === 0, '没有 models.json 时返回空列表')
  ok(readCustomProviders({ providers: 'bad' }).length === 0, 'providers 不是对象时返回空列表')
  ok(readCustomProviders({ providers: { 'yan-x': null } }).length === 1, '条目是 null 也能读（不抛）')
  const untouched = mergeCustomProviders(null, [], [])
  ok(untouched.changed === false, '没有任何改动时不写盘')

  const many = { providers: { commandcode: { models: Array.from({ length: 94 }, (_, i) => ({ id: `m${i}` })) }, local: { models: [{ id: 'a' }] }, 'yan-big': { models: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] } } }
  const collapsed = { providers: { commandcode: { models: [{ id: 'm0' }] } } }
  const collapseRisk = modelsWriteRisk(many, collapsed)
  ok(collapseRisk.dropped.includes('local') && collapseRisk.dropped.includes('yan-big'), '整份覆盖丢掉的服务商被列出', JSON.stringify(collapseRisk))
  ok(collapseRisk.shrink.some((item) => item.provider === 'commandcode' && item.before === 94 && item.after === 1), '模型从 94 缩到 1 算大幅减少', JSON.stringify(collapseRisk))
  const shrinkOwn = mergeCustomProviders(many, [{ id: 'yan-big', api: 'openai-completions', baseUrl: 'https://x', models: [{ id: 'a' }] }], [])
  const shrinkOwnRisk = modelsWriteRisk(many, shrinkOwn.next)
  ok(shrinkOwnRisk.dropped.length === 0 && shrinkOwnRisk.shrink.length === 1 && shrinkOwnRisk.shrink[0].provider === 'yan-big', '表单只剩一个模型时需要确认，其他服务商不受影响', JSON.stringify(shrinkOwnRisk))
  const grow = mergeCustomProviders(many, [{ id: 'yan-big', api: 'openai-completions', baseUrl: 'https://x', models: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }], [])
  ok(modelsWriteRisk(many, grow.next).shrink.length === 0, '少量减少不打扰')
  const removeOwn = mergeCustomProviders(many, [], ['yan-big'])
  ok(modelsWriteRisk(many, removeOwn.next, ['yan-big']).dropped.length === 0, '显式删除的服务商不算意外丢失')
  ok(modelsWriteRisk(null, collapsed).dropped.length === 0, '没有旧文件时没有风险')

  await runCapabilityTests(ok, mod)
}

async function runCapabilityTests(ok, mod) {
  const { parseModelEntries, describeDiscoveredModels, catalogKey, validateCustomProvider, readCustomProviders } = mod

  const commandcode = {
    object: 'list',
    data: [
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', context_length: 1000000, supported_endpoints: ['/messages'] },
      { id: 'gpt-6-astra', context_length: 272000, supported_endpoints: ['/chat/completions', '/responses'] },
      { id: 'deepseek/deepseek-v4-pro', supported_endpoints: ['/chat/completions'] },
      { id: 'vendor/unknown-model', supported_endpoints: ['/chat/completions'] }
    ]
  }
  const found = parseModelEntries(commandcode)
  ok(found.length === 4 && found[0].contextWindow === 1000000, '读出端点给的上下文长度')
  ok(found[0].endpoints?.join() === '/messages', '读出端点给的开放接口')
  const openrouter = parseModelEntries({ data: [{ id: 'a/b', supported_parameters: ['tools', 'reasoning'], architecture: { input_modalities: ['text', 'image'] } }] })
  ok(openrouter[0].reasoning === true && openrouter[0].image === true, 'OpenRouter 式 supported_parameters / input_modalities 被识别')

  ok(catalogKey('Qwen/Qwen3.8-Max') === 'qwen3-8-max' && catalogKey('x:free') === 'x', '键去掉厂商前缀、:free 与点号差异')
  ok(catalogKey(' deepseek/deepseek-v4-pro ') === catalogKey('deepseek-v4-pro'), '带不带厂商前缀查到同一个键')

  const catalog = {
    'claude-sonnet-5-5': { provider: 'anthropic', api: 'anthropic-messages', reasoning: true, input: ['text', 'image'], contextWindow: 1000000, maxTokens: 128000, thinkingLevelMap: { off: null, max: 'max' } },
    'gpt-6-astra': { provider: 'openai', api: 'openai-responses', reasoning: true, maxTokens: 128000, thinkingLevelMap: { off: null, xhigh: 'xhigh' } },
    'deepseek-v4-pro': { provider: 'deepseek', api: 'openai-completions', reasoning: true, maxTokens: 384000, thinkingLevelMap: { high: 'high', max: 'max' } }
  }
  const described = describeDiscoveredModels(found, { api: 'openai-completions', baseUrl: 'https://api.example.com/provider/v1/' }, catalog)
  const [claude, gpt, deepseek, unknown] = described
  ok(claude.api === 'anthropic-messages', '只开放 /messages 的模型单独改走 Anthropic 协议')
  ok(claude.baseUrl === 'https://api.example.com/provider', '改走 Anthropic 时地址去掉 /v1（SDK 自己拼 /v1/messages）')
  ok(claude.reasoning === true && claude.thinkingLevelMap?.max === 'max', 'Claude 从目录拿到思考能力与档位映射（协议一致）')
  ok(claude.name === 'Claude Sonnet 5.5' && claude.input?.includes('image'), '名称与图片输入被补上')
  ok(gpt.api === undefined && gpt.baseUrl === undefined, '开放了服务默认协议的模型不改协议')
  ok(gpt.reasoning === true && gpt.thinkingLevelMap === undefined, '协议与目录不一致时只标能思考，不照搬档位映射')
  ok(gpt.contextWindow === 272000 && gpt.maxTokens === 128000, '上下文以端点为准，输出上限取目录')
  ok(deepseek.reasoning === true && deepseek.thinkingLevelMap === undefined, 'Chat Completions 不照搬档位映射（各家方言不同）')
  ok(unknown.reasoning === undefined && unknown.api === undefined, '目录里没有的模型不猜')

  const anthropicProvider = describeDiscoveredModels(
    [{ id: 'gpt-6-astra', endpoints: ['/chat/completions'] }],
    { api: 'anthropic-messages', baseUrl: 'https://relay.example.com' },
    catalog
  )
  ok(anthropicProvider[0].api === 'openai-completions' && anthropicProvider[0].baseUrl === 'https://relay.example.com/v1', 'Anthropic 服务里只开放 Chat Completions 的模型补上 /v1')

  const valid = validateCustomProvider({ id: 'yan-relay', api: 'openai-completions', baseUrl: 'https://api.example.com/v1', models: described })
  ok(valid.ok, '带单模型协议的条目能通过校验')
  const kept = valid.value?.models[0]
  ok(kept?.api === 'anthropic-messages' && kept.baseUrl === 'https://api.example.com/provider' && kept.thinkingLevelMap?.max === 'max', '校验保留单模型协议、地址与档位映射')
  const badApi = validateCustomProvider({ id: 'yan-relay', api: 'openai-completions', baseUrl: 'https://a.example/v1', models: [{ id: 'm', api: 'bedrock-converse-stream' }] })
  ok(!badApi.ok, '单模型协议不在可选范围时拒绝')
  const badUrl = validateCustomProvider({ id: 'yan-relay', api: 'openai-completions', baseUrl: 'https://a.example/v1', models: [{ id: 'm', baseUrl: '!curl x' }] })
  ok(!badUrl.ok, '单模型地址也不能是可执行字符串')
  const noReasoningMap = validateCustomProvider({ id: 'yan-relay', api: 'openai-completions', baseUrl: 'https://a.example/v1', models: [{ id: 'm', thinkingLevelMap: { high: 'high' } }] })
  ok(noReasoningMap.ok && noReasoningMap.value?.models[0].thinkingLevelMap === undefined, '取消「推理」后不保留档位映射')
  const views = readCustomProviders({ providers: { 'yan-relay': { api: 'openai-completions', baseUrl: 'https://a.example/v1', models: [{ id: 'c', api: 'anthropic-messages', baseUrl: 'https://a.example', reasoning: true, thinkingLevelMap: { max: 'max', bogus: 'x' } }] } } })
  ok(views[0].models[0].api === 'anthropic-messages' && views[0].models[0].thinkingLevelMap?.bogus === undefined, '读回保留单模型协议，丢弃未知档位键')

  const { readFileSync } = await import('node:fs')
  const table = JSON.parse(readFileSync('resources/pi-extensions/generated/pi-model-catalog.json', 'utf8'))
  const models = table.models ?? {}
  ok(Object.keys(models).length > 300, `能力表有内容（${Object.keys(models).length} 个模型，pi ${table.piVersion}）`)
  ok(models['claude-sonnet-4-6']?.reasoning === true && models['claude-sonnet-4-6']?.api === 'anthropic-messages', '能力表里 Claude 取原厂条目且支持思考')
  await runCommandcodeExtensionTests(ok, table.models)

  let runtime
  try { runtime = JSON.parse(readFileSync('resources/pi-runtime/current.json', 'utf8')).version } catch { runtime = undefined }
  ok(!runtime || runtime === table.piVersion, `能力表对应随包 pi 版本（表 ${table.piVersion} / 运行时 ${runtime ?? '无'}；不一致就跑 node scripts/gen-pi-model-catalog.mjs）`)
}

async function runCommandcodeExtensionTests(ok, catalog) {
  const { mkdtempSync, writeFileSync, rmSync, existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const ext = await import('../resources/pi-extensions/commandcode.js')
  const dir = mkdtempSync(join(tmpdir(), 'yan-cc-ext-'))
  try {
    ok(ext.hasCredential(dir, {}) === false, '没有凭证时不接管')
    ok(ext.hasCredential(dir, { COMMANDCODE_API_KEY: 'k' }) === true, '环境变量里的密钥也算凭证')
    writeFileSync(join(dir, 'auth.json'), JSON.stringify({ commandcode: { type: 'api_key', key: 'user_x' } }))
    ok(ext.hasCredential(dir, {}) === true, '凭证页写进 auth.json 的密钥被识别')
    ok(ext.handWritten(dir) === false, 'models.json 没写 commandcode 时由扩展接管')
    writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { commandcode: { baseUrl: 'https://x', models: [] } } }))
    ok(ext.handWritten(dir) === true, '用户手写了 commandcode 时让位')

    const body = { data: [
      { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', context_length: 1000000, supported_endpoints: ['/messages'] },
      { id: 'moonshotai/Kimi-K2.6', supported_endpoints: ['/chat/completions'] },
      { id: 'vendor/no-such-model', supported_endpoints: ['/chat/completions'] }
    ] }
    let asked = ''
    const entries = await ext.fetchModels(catalog, async (url, init) => {
      asked = url
      ok(!init?.headers, '拉模型列表不带密钥（公开接口）')
      return { ok: true, json: async () => body }
    })
    ok(asked === `${ext.BASE_URL}/models`, '从 Command Code 的 /models 拉列表')
    const models = ext.toPiModels(entries)
    const claude = models.find((m) => m.id === 'claude-sonnet-4-6')
    const kimi = models.find((m) => m.id === 'moonshotai/Kimi-K2.6')
    const unknown = models.find((m) => m.id === 'vendor/no-such-model')
    ok(claude?.api === 'anthropic-messages' && claude.baseUrl === 'https://api.commandcode.ai/provider', 'Claude 走 Anthropic 接口，地址去掉 /v1')
    ok(claude?.reasoning === true && kimi?.reasoning === true, '能思考的模型被标出（有思考档位）')
    ok(unknown?.reasoning === false && unknown.contextWindow > 0 && unknown.maxTokens > 0, '不认识的模型不标思考，但定义完整')
    ok(models.every((m) => m.name && Array.isArray(m.input) && m.cost && m.contextWindow && m.maxTokens), 'pi 要求的字段（名称、输入、费用、上下文、输出上限）齐全')
    ok(models.every((m) => m.compat?.sendSessionAffinityHeaders === true), '每个模型都开会话头，Command Code 要求带会话 ID')

    const failing = await ext.fetchModels(catalog, async () => ({ ok: false, status: 503 })).then(() => 'resolved', () => 'rejected')
    ok(failing === 'rejected', '端点出错时抛出，由调用方沿用缓存')

    const registered = []
    const pi = { registerProvider: (id, config) => registered.push({ id, config }) }
    rmSync(join(dir, 'models.json'))
    writeFileSync(join(dir, 'yan-commandcode-models.json'), JSON.stringify({ models: entries }))
    const prev = process.env.PI_CODING_AGENT_DIR
    const realFetch = globalThis.fetch
    globalThis.fetch = async () => ({ ok: true, json: async () => body })
    process.env.PI_CODING_AGENT_DIR = dir
    try {
      await ext.default(pi)
      ok(registered[0]?.id === 'commandcode' && registered[0].config.models.length === 3, '有缓存时先用缓存注册 commandcode')
      ok(!('apiKey' in registered[0].config), '扩展不碰密钥，交给 pi 从 auth.json 取')
      registered.length = 0
      writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { commandcode: { baseUrl: 'https://x', models: [] } } }))
      await ext.default(pi)
      ok(registered.length === 0, '手写配置存在时扩展什么也不做')
    } finally {
      await new Promise((r) => setTimeout(r, 50))
      globalThis.fetch = realFetch
      if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR
      else process.env.PI_CODING_AGENT_DIR = prev
    }
    ok(existsSync(join(dir, 'yan-commandcode-models.json')), '缓存文件在 pi 目录里')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export default runCustomProviderTests

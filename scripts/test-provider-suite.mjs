import { runSuite } from './lib/test-suite.mjs'
import { readFileSync } from 'node:fs'

await runSuite(import.meta.url, async (ok, compile) => {
  // test-provider-brands
  {
    const b = await compile('src/renderer/src/features/settings/models/provider-brands.ts')
    const catalog = readFileSync(new URL('../src/main/credentials.ts', import.meta.url), 'utf8')
    const slotOf = (id) => catalog.match(new RegExp(`id: '${id}',(?:(?!id: ')[\\s\\S])*?authKey: '([^']+)'`))?.[1]
    for (const brand of b.PROVIDER_BRANDS) {
        for (const v of brand.variants) ok(!!slotOf(v.id), `品牌项都在主进程凭据目录里：${v.id}`)
        for (const [, id] of brand.prefixes ?? []) ok(brand.variants.some((v) => v.id === id), `前缀判断指向本品牌的项：${id}`)
      }
    ok(slotOf('xai') === slotOf('xai-api') && slotOf('openrouter') === slotOf('openrouter-key'), '订阅/Key 两项本来就共用一个凭据位，合并只在界面上')
    const providers = ['openai-codex', 'xai', 'deepseek', 'moonshotai', 'kimi-coding', 'moonshotai-cn', 'groq', 'xai-api'].map((id) => ({ id }))
    const rows = b.groupByBrand(providers)
    ok(rows.map((r) => r.id).join(',') === 'openai-codex,xai,deepseek,kimi,groq', '同一家归成一行，位置取第一次出现处', rows.map((r) => r.id).join(','))
    ok(rows.find((r) => r.id === 'kimi').members.length === 3 && rows.find((r) => r.id === 'xai').members.length === 2, '一行里带着这家的全部凭据项')
    ok(b.entryIdOf('moonshotai-cn') === 'kimi' && b.entryIdOf('deepseek') === 'deepseek', '推荐列表的 provider id 换成行 id')
    const kimi = b.brandOf('moonshotai-cn')
    const qwen = b.brandOf('qwen-token-plan-cn')
    const xiaomi = b.brandOf('xiaomi')
    ok(b.defaultVariant(kimi, { lang: 'zh-CN' }).id === 'moonshotai-cn', '中文界面默认国内')
    ok(b.defaultVariant(kimi, { lang: 'en-US' }).id === 'moonshotai', '英文界面默认国际')
    ok(b.defaultVariant(kimi, { lang: 'zh-CN', ready: new Set(['kimi-coding']) }).id === 'kimi-coding', '已连上的那项优先')
    ok(b.defaultVariant(kimi, { lang: 'en-US', prefer: ['moonshotai-cn'] }).id === 'moonshotai-cn', '调用方点名的项其次')
    const axes = (id) => !b.brandOf(id) ? '' : b.axesOf(b.brandOf(id), b.variantOf(id)).map((a) => `${a.axis}:${a.options.join('/')}=${a.value}`).join(' ')
    ok(axes('moonshotai-cn') === 'plan:platform/coding=platform region:cn/global=cn', 'Kimi 开放平台：套餐 + 区域两组分段', axes('moonshotai-cn'))
    ok(axes('kimi-coding') === 'plan:platform/coding=coding', 'Kimi For Coding 没有区域分段', axes('kimi-coding'))
    ok(axes('xiaomi') === 'plan:payg/tokenplan=payg', '小米按量付费不显示区域')
    ok(axes('xiaomi-token-plan-sgp') === 'plan:payg/tokenplan=tokenplan region:cn/sgp/ams=sgp', '小米套餐三个区域')
    ok(axes('xai') === 'mode:key/sub=sub', 'xAI 订阅/Key 一组分段')
    ok(b.brandOf('deepseek') === undefined && b.variantOf('deepseek') === undefined, '不属于任何品牌的没有分段')
    ok(b.pickVariant(qwen, b.variantOf('qwen-token-plan-cn'), 'plan', 'individual', 'en-US').id === 'qwen-token-plan-individual-cn', '换套餐时保持原区域')
    ok(b.pickVariant(qwen, b.variantOf('qwen-token-plan-individual-cn'), 'region', 'global', 'zh-CN').id === 'qwen-token-plan-individual', '换区域时保持原套餐')
    ok(b.pickVariant(kimi, b.variantOf('kimi-coding'), 'plan', 'platform', 'en-US').id === 'moonshotai', '从没有区域的项切回来按界面语言选区域')
    ok(b.pickVariant(xiaomi, b.variantOf('xiaomi'), 'plan', 'tokenplan', 'zh-CN').id === 'xiaomi-token-plan-cn', '小米切到套餐默认国内')
    ok(b.detectVariant(kimi, '  sk-kimi-abc') === 'kimi-coding', 'sk-kimi- 前缀判断为 Kimi For Coding')
    ok(b.detectVariant(kimi, 'sk-abc') === undefined, '判断不了就不动')
    ok(b.detectVariant(b.brandOf('xai'), 'xai-123') === 'xai-api' && b.detectVariant(b.brandOf('openrouter'), 'sk-or-v1-x') === 'openrouter-key', 'xAI、OpenRouter 的 Key 前缀切到 Key 方式')
    ok(b.brandedName('xai', 'zh-CN') === 'xAI（Grok）' && b.brandedName('openrouter-key', 'en-US') === 'OpenRouter', '订阅/Key 共用凭据，名字里不再带「订阅」「API key」')
    ok(b.brandedName('moonshotai-cn', 'zh-CN') === 'Kimi（开放平台 · 国内）', '选择器里区域写在括号里', b.brandedName('moonshotai-cn', 'zh-CN'))
    ok(b.brandedName('kimi-coding', 'en-US') === 'Kimi For Coding', '套餐名已含品牌名时不重复', b.brandedName('kimi-coding', 'en-US'))
    ok(b.brandedName('deepseek', 'zh-CN') === undefined, '不属于品牌时沿用原名')
    ok(b.variantLabel('qwen-token-plan', 'zh-CN') === '团队 · 国际', '区分词按套餐、区域顺序')
    ok(/国际/.test(b.wrongRegionHint('moonshotai-cn', 'zh-CN') ?? ''), 'Kimi 国内 Key 被拒时提示试国际')
    ok(/China/.test(b.wrongRegionHint('minimax', 'en-US') ?? ''), 'MiniMax 国际 Key 被拒时提示试国内')
    ok(b.wrongRegionHint('kimi-coding', 'zh-CN') === undefined && b.wrongRegionHint('deepseek', 'zh-CN') === undefined, '没有区域可换时不提示')
  }
  // test-provider-model-sync
  {
    const { runProviderModelAutoSync, autoSyncCandidates, noteProviderSynced, AUTO_SYNC_INTERVAL_MS } = await compile('src/main/provider-model-sync.ts')
    const day = AUTO_SYNC_INTERVAL_MS
    const now = 10 * day
    const isLocal = (url) => /127\.0\.0\.1|localhost/.test(url)
    const view = (id, extra = {}) => ({ id, api: 'openai-completions', baseUrl: `https://${id}.example.com/v1`, models: [{ id: 'm' }], hasApiKey: true, ...extra })
    const list = [
        view('yan-fresh'),
        view('yan-stale'),
        view('yan-never'),
        view('yan-nokey', { hasApiKey: false }),
        view('yan-local', { baseUrl: 'http://127.0.0.1:8080/v1' })
      ]
    const stamps = { 'yan-fresh': now - day / 2, 'yan-stale': now - day - 1, 'yan-gone': now - day * 5 }
    ok(
        JSON.stringify(autoSyncCandidates(list, stamps, now, isLocal)) === '["yan-stale","yan-never"]',
        '24 小时内同步过、没 Key、本地端点都跳过'
      )
    ok(autoSyncCandidates([view('yan-x')], { 'yan-x': now + day }, now, isLocal).length === 1, '时间戳在未来（系统时钟回拨）时照常同步')
    const calls = []
    let written = null
    const outcome = await runProviderModelAutoSync({
        list: async () => list,
        sync: async (id) => {
          calls.push(id)
          if (id === 'yan-stale') return { ok: true, added: ['new-1', 'new-2'], message: '' }
          throw new Error('offline')
        },
        readStamps: async () => ({ ...stamps }),
        writeStamps: async (next) => { written = next },
        isLocal,
        now: () => now
      })
    ok(JSON.stringify(calls) === '["yan-stale","yan-never"]', '只对到期的服务发请求，且逐个进行')
    ok(outcome.added.length === 1 && outcome.added[0].provider === 'yan-stale' && outcome.added[0].models.length === 2, '汇总新增模型')
    ok(written?.['yan-never'] === now, '同步失败也记下时间，避免每次启动都重试')
    ok(written?.['yan-fresh'] === stamps['yan-fresh'], '未到期的时间戳保持不变')
    ok(!('yan-gone' in written), '已删除服务的时间戳被清掉')
    let wroteAgain = false
    const idle = await runProviderModelAutoSync({
        list: async () => [view('yan-fresh')],
        sync: async () => { throw new Error('should not call') },
        readStamps: async () => ({ 'yan-fresh': now - 1 }),
        writeStamps: async () => { wroteAgain = true },
        isLocal,
        now: () => now
      })
    ok(idle.checked.length === 0 && !wroteAgain, '没有到期服务时不发请求也不写文件')
    const broken = await runProviderModelAutoSync({
        list: async () => [view('yan-a')],
        sync: async () => ({ ok: true, added: [], message: '' }),
        readStamps: async () => { throw new Error('corrupt') },
        writeStamps: async () => {},
        isLocal,
        now: () => now
      })
    ok(broken.checked.length === 1 && broken.added.length === 0, '时间戳文件损坏时按从未同步处理')
    let manual = null
    await noteProviderSynced('yan-a', { readStamps: async () => ({ 'yan-b': 1 }), writeStamps: async (next) => { manual = next }, now: () => now })
    ok(manual?.['yan-a'] === now && manual?.['yan-b'] === 1, '手动刷新成功后也重置 24 小时计时')
  }
})

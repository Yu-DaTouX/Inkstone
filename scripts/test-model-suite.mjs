import './lib/test-isolate.mjs'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importTestOutput } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

const reactCjs = createRequire(import.meta.url)('react')
const syncStore = reactCjs.useSyncExternalStore
reactCjs.useSyncExternalStore = (subscribe, get) => syncStore(subscribe, get, get)
const { createElement } = await import('react')
const { renderToStaticMarkup } = await import('react-dom/server')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const posix = (p) => p.replace(/\\/g, '/')

await runSuite(import.meta.url, async (ok, compile, { compileInline }) => {
  {
    const clock = await readFile('src/renderer/src/patterns/model-bot/clock.ts', 'utf8')
    const { change } = await compileInline(`
      import { followTool, IDLE_TOOL } from './src/renderer/src/patterns/model-bot/draw'
      const reduced = true
      ${clock.slice(clock.indexOf('function toolOf('), clock.indexOf('function moving('))}
      export function change(tool, incoming) {
        const entry = { mood: 'work', dirty: false, tool: tool ?? IDLE_TOOL, incoming }
        trackTool(entry, 1)
        return entry
      }
    `)
    const command = { look: 'command', id: 'a' }
    const first = change(null, command)
    ok(first.dirty, '减少动效时进入工具状态也要静态重绘')
    ok(!change(first.tool, command).dirty, '工具未变不重复重绘')
    const second = change(first.tool, { look: 'read', id: 'b' })
    ok(second.dirty && second.tool.id === 'b', '同一状态切换工具重绘')
    const idle = change(second.tool, null)
    ok(idle.dirty && !idle.tool.look, '无持续时钟时工具结束立即恢复静态姿态')
  }
  // test-model-bot-pace
  {
    const { paintDue } = await compile('src/renderer/src/patterns/model-bot/clock.ts')
    const run = (steps) => {
        const entry = { dirty: false, moved: false }
        return steps.map(([active, paced]) => paintDue(entry, active, paced))
      }
    const settled = run([[true, true], [true, false], [false, false], [false, false]])
    ok(settled[0] && !settled[1], '在动时只在节拍上画')
    ok(settled[2], '从在动变静止的那一帧即使不在节拍上也补画一次静止姿态')
    ok(!settled[3], '静止后不再重画')
    const onBeat = run([[true, true], [false, true], [false, true]])
    ok(onBeat[1] && !onBeat[2], '停下的那一帧恰在节拍上时只画一次')
    const idle = run([[false, true], [false, false]])
    ok(!idle[0] && !idle[1], '一直静止且没有标脏时不画')
    const entry = { dirty: true, moved: false }
    ok(paintDue(entry, false, false) && !entry.dirty, '标脏时立即画并清除标记')
    ok(paintDue({ dirty: true, moved: false }, true, false), '在动但不在节拍上时，标脏仍立即画')
    const marked = { dirty: true, moved: false }
    paintDue(marked, true, false)
    ok(paintDue(marked, false, false), '标脏画的是运动中的姿态时，停下后仍补画静止姿态')
  }
  // test-model-picker-providers
  {
    const providers = await compile('src/renderer/src/t3/adapters/providers.ts')
    const info = (id, kind, status, authKey = id, name = id) => ({ id, name, kind, status, authKey, envVar: '', ...(kind === 'subscription' ? { inAppLogin: true } : {}) })
    const entries = providers.providerInstanceEntries({
        models: [{ id: '~anthropic/claude-opus-latest', name: 'Anthropic: Claude Opus Latest', provider: 'openrouter', reasoning: true, contextWindow: 1 }],
        providers: [
          info('openrouter', 'subscription', 'missing', 'openrouter', 'OpenRouter'),
          info('openrouter-key', 'api_key', 'ready', 'openrouter', 'OpenRouter（API key）'),
          info('xai', 'subscription', 'missing', 'xai', 'xAI'),
          info('xai-api', 'api_key', 'ready', 'xai', 'xAI（API key）'),
          info('openai-codex', 'subscription', 'ready', '')
        ],
        order: [],
        setupMessage: () => ''
      })
    const ids = entries.map((entry) => entry.instanceId)
    ok(!ids.includes('openrouter-key') && !ids.includes('xai-api'), '凭据项按 authKey 归并，不再多出空的「（API key）」供应商', ids.join(','))
    ok(ids.filter((id) => id === 'openrouter').length === 1, 'OpenRouter 只出现一次')
    const xai = entries.find((entry) => entry.instanceId === 'xai')
    ok(xai?.isAvailable === true && xai.displayName === 'xAI', '只配了 key 时归并后的供应商仍可用，名称取订阅项', JSON.stringify(xai))
    ok(ids.includes('openai-codex'), '没有 authKey 的订阅按自身 id 保留')
    const slots = [1, 2].map(i => 'openai-codex-' + i + '-' + String(i).repeat(24))
    const picker = models => providers.providerInstanceEntries({ models: models.map(provider => ({ provider, id: 'm' })),
      providers: [info('openai-codex', 'subscription', 'ready', '', 'ChatGPT')], order: ['openai-codex'], setupMessage: () => '' })
    const dual = picker(slots)
    ok(dual.length === 2 && dual.every((e, i) => e.instanceId === slots[i] && e.displayName === 'ChatGPT' && providers.shouldShowInstanceBadge(e.driverKind)), '两个 ChatGPT 账号分别展示，不额外保留空的原生供应商')
    ok(!providers.shouldShowInstanceBadge(picker(['openai-codex'])[0].driverKind) && !providers.shouldShowInstanceBadge(picker(slots.slice(1))[0].driverKind), '单账号及删除后只剩一号时不加角标')
    const groups = await compile('src/shared/model-picker-groups.ts')
    const vendor = groups.modelVendor('~anthropic/claude-opus-latest')
    ok(vendor?.key === 'anthropic' && vendor.label === 'Anthropic', 'OpenRouter 的 ~ 别名归到正确厂商', JSON.stringify(vendor))
    ok(groups.modelVendor('~deepseek/deepseek-flash-latest')?.key === 'deepseek', '~deepseek 归到 DeepSeek')
    const order = await compile('src/renderer/src/t3/components/chat/providerSidebarOrder.ts')
    const icons = Array.from({ length: 5 }, (_, i) => ({ top: i * 44, height: 40 }))
    ok(order.providerDropIndex(icons, 1, 0) === 1, '没拖动时原位')
    ok(order.providerDropIndex(icons, 1, 40) === 1, '没过下一项中心时不换位')
    ok(order.providerDropIndex(icons, 1, 45) === 2, '过了下一项中心就换到下一位')
    ok(order.providerDropIndex(icons, 1, 3 * 44) === 4, '拖到底（被夹在末项）能放到最后')
    ok(order.providerDropIndex(icons, 3, -3 * 44) === 0, '拖到顶能放到最前')
    ok(order.providerDropIndex(icons, 4, -45) === 3, '往上过了上一项中心就换位')
    ok(order.moveProviderAt(['a', 'b', 'c', 'd'], 0, 2).join() === 'b,c,a,d', '往后挪')
    ok(order.moveProviderAt(['a', 'b', 'c', 'd'], 3, 1).join() === 'a,d,b,c', '往前挪')
    ok(order.moveProviderAt(['a', 'b'], 0, 5).join() === 'a,b', '越界不动')
    const merged = order.mergeVisibleProviderOrder(['openai', 'off', 'deepseek', 'anthropic'], ['anthropic', 'openai', 'deepseek'])
    ok(merged.join() === 'anthropic,off,openai,deepseek', '侧栏没列出的（已停用）供应商留在原位', merged.join())
    const sortable = ['openai', 'deepseek', 'anthropic', 'antigravity', 'newcomer'].map((instanceId) => ({ instanceId }))
    const sorted = order.sortByProviderOrder(sortable, ['antigravity', 'anthropic', 'openai', 'deepseek']).map((e) => e.instanceId)
    ok(sorted.join() === 'antigravity,anthropic,openai,deepseek,newcomer', '按保存的顺序排，Antigravity 也能挪，新增供应商排在末尾', sorted.join())
    ok(order.sortByProviderOrder(sortable, []).map((e) => e.instanceId).join() === sortable.map((e) => e.instanceId).join(), '没保存过顺序时保持原样')
  }

  // B2 #4: 外层供应商排序展开旧 openai-codex，且拖动写回不丢/不写坏旧记录
  {
    const prevGlobals = {
      window: globalThis.window,
      localStorage: globalThis.localStorage,
      document: globalThis.document,
      requestAnimationFrame: globalThis.requestAnimationFrame,
      cancelAnimationFrame: globalThis.cancelAnimationFrame
    }
    const storage = new Map()
    globalThis.localStorage = {
      getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
      setItem: (k, v) => { storage.set(String(k), String(v)) },
      removeItem: (k) => { storage.delete(String(k)) },
      clear: () => storage.clear(),
      key: () => null,
      length: 0
    }
    globalThis.window = globalThis
    globalThis.window.addEventListener = () => undefined
    globalThis.window.removeEventListener = () => undefined
    globalThis.document = { readyState: 'complete', addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [], activeElement: null }
    globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id)

    await mkdir(join(ROOT, '.tmp'), { recursive: true })
    const dir = await mkdtemp(join(ROOT, '.tmp', 'model-order-'))
    try {
      const entry = join(dir, 'entry.ts')
      await writeFile(
        entry,
        `export { useComposerModelAdapter } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/t3/adapters/composer-model.ts')))}\n` +
          `export { ModelVisibilityGroup } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/features/settings/models/ModelVisibilityGroup.tsx')))}\n` +
          `export { useStore } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/state/store.ts')))}\n` +
          `export { I18nProvider } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/i18n/index.tsx')))}\n`
      )
      const clicks = []
      const switches = []
      globalThis.__modelTestClicks = clicks
      globalThis.__modelTestSwitches = switches
      const cossCapturePlugin = {
        name: 'coss-capture',
        setup(build) {
          build.onResolve({ filter: /ui-coss\/(button|switch)$/ }, (args) =>
            /[\\/]settings[\\/]coss[\\/]kit\.tsx$/.test(args.importer)
              ? { path: args.path.endsWith('button') ? 'button' : 'switch', namespace: 'coss-capture' }
              : undefined
          )
          build.onLoad({ filter: /^button$/, namespace: 'coss-capture' }, () => ({
            loader: 'js',
            contents: `
              import { createElement } from 'react'
              export function Button({ onClick, children, ...rest }) {
                if (typeof onClick === 'function') globalThis.__modelTestClicks.push({ label: rest['aria-label'] || '', testId: rest['data-testid'] || '', pressed: rest['aria-pressed'], onClick })
                return createElement('button', { type: 'button', ...rest }, children)
              }
            `
          }))
          build.onLoad({ filter: /^switch$/, namespace: 'coss-capture' }, () => ({
            loader: 'js',
            contents: `
              import { createElement } from 'react'
              export function Switch({ onCheckedChange, checked, disabled, ...rest }) {
                if (typeof onCheckedChange === 'function') globalThis.__modelTestSwitches.push({ label: rest['aria-label'] || '', checked: !!checked, disabled: !!disabled, onChange: onCheckedChange })
                return createElement('input', { type: 'checkbox', checked: !!checked, disabled: !!disabled, readOnly: true, ...rest })
              }
            `
          }))
        }
      }
      const mod = await importTestOutput({
        entryPoints: [entry],
        outfile: join(dir, 'bundle.mjs'),
        logLevel: 'silent',
        jsx: 'automatic',
        loader: { '.json': 'json', '.css': 'empty' },
        plugins: [cossCapturePlugin],
        external: ['react', 'react-dom', 'react-dom/server', 'react-aria-components', 'react-aria', 'react-stately', '@react-aria/*', '@react-stately/*', '@react-types/*', '@phosphor-icons/react', '@base-ui/react', '@base-ui/react/*']
      })

      const patches = []
      globalThis.window.yan = {
        patchSettings: async (patch) => {
          patches.push(patch)
          const cur = mod.useStore.getState().settings ?? {}
          const next = { ...cur, ...patch }
          mod.useStore.setState({ settings: next })
          return next
        },
        antigravity: { discover: async () => null }
      }

      const slot1 = 'openai-codex-1-' + '1'.repeat(24)
      const slot2 = 'openai-codex-2-' + '2'.repeat(24)
      const makeModel = (provider, id, extra = {}) => ({ provider, id, name: id, reasoning: false, contextWindow: 128000, ...extra })
      const readAdapter = () => {
        let captured = null
        function Probe() {
          captured = mod.useComposerModelAdapter()
          return null
        }
        renderToStaticMarkup(createElement(mod.I18nProvider, { lang: 'zh-CN' }, createElement(Probe)))
        return captured
      }

      mod.useStore.setState({
        ...mod.useStore.getInitialState(),
        models: [
          makeModel('anthropic', 'claude-sonnet-4'),
          makeModel('google', 'gemini-2.5-pro'),
          makeModel(slot1, 'gpt-5.4', { accountDefault: true }),
          makeModel(slot2, 'gpt-5.4')
        ],
        authProviders: [
          { id: 'openai-codex', name: 'ChatGPT', kind: 'subscription', status: 'ready', authKey: '', envVar: '', inAppLogin: true },
          { id: 'anthropic', name: 'Anthropic', kind: 'api_key', status: 'ready', authKey: 'anthropic', envVar: '' },
          { id: 'google', name: 'Google', kind: 'api_key', status: 'ready', authKey: 'google', envVar: '' }
        ],
        settings: {
          cwd: 'C:/work',
          projects: [],
          modelProviderOrder: ['openai-codex', 'anthropic', 'google'],
          modelFavorites: [],
          modelHidden: []
        }
      })

      const adapter = readAdapter()
      const ids = adapter.instanceEntries.map((e) => e.instanceId)
      ok(ids[0] === slot1 && ids[1] === slot2 && ids[2] === 'anthropic' && ids[3] === 'google',
        '外层排序按旧 openai-codex 展开成编号账号并保持在首位', ids.join(','))

      // 拖动排序写回时：保留设置里暂时不在当前列表中的旧供应商记录，并展开旧 openai-codex 不留重复/脏键
      patches.length = 0
      mod.useStore.setState({
        settings: {
          ...mod.useStore.getState().settings,
          modelProviderOrder: ['custom-offline', 'openai-codex', 'anthropic', 'google']
        }
      })
      const adapterWithOffline = readAdapter()
      adapterWithOffline.reorderInstances(['google', slot1, slot2, 'anthropic'])
      await new Promise((r) => setTimeout(r, 10))
      const saved = patches.at(-1)?.modelProviderOrder ?? []
      ok(saved[0] === 'custom-offline' && saved[1] === 'google' && saved[2] === slot1 && saved[3] === slot2 && saved[4] === 'anthropic' && !saved.includes('openai-codex'),
        '拖动排序写回时保留未加载的旧供应商记录且不残留未展开的 openai-codex', saved.join(','))

      // 未出现编号槽位（如单号未绑定或 Codex 暂不可用）时，拖动其他供应商不得写坏旧 openai-codex 记录
      patches.length = 0
      mod.useStore.setState({
        models: [
          makeModel('anthropic', 'claude-sonnet-4'),
          makeModel('google', 'gemini-2.5-pro')
        ],
        authProviders: [
          { id: 'anthropic', name: 'Anthropic', kind: 'api_key', status: 'ready', authKey: 'anthropic', envVar: '' },
          { id: 'google', name: 'Google', kind: 'api_key', status: 'ready', authKey: 'google', envVar: '' }
        ],
        settings: {
          ...mod.useStore.getState().settings,
          modelProviderOrder: ['openai-codex', 'anthropic', 'google']
        }
      })
      const adapterNoCodex = readAdapter()
      adapterNoCodex.reorderInstances(['google', 'anthropic'])
      await new Promise((r) => setTimeout(r, 10))
      const savedNoCodex = patches.at(-1)?.modelProviderOrder ?? []
      ok(savedNoCodex[0] === 'openai-codex' && savedNoCodex[1] === 'google' && savedNoCodex[2] === 'anthropic',
        'Codex 暂未加载时拖动其他供应商仍保留原位置的旧 openai-codex 记录', savedNoCodex.join(','))

      // B2 #5: 旧 openai-codex 收藏与隐藏记录在选择器与「设置 → 模型」两处兼容并去重，写回不留旧新重复且不丢其他供应商
      const renderVisibility = () => {
        clicks.length = 0
        switches.length = 0
        return renderToStaticMarkup(createElement(mod.I18nProvider, { lang: 'zh-CN' }, createElement(mod.ModelVisibilityGroup)))
      }
      const dualModels = [
        makeModel(slot1, 'gpt-5.4', { name: 'GPT-5.4', accountDefault: true }),
        makeModel(slot1, 'gpt-5.1', { name: 'GPT-5.1', accountDefault: true }),
        makeModel(slot1, 'gpt-5.2', { name: 'GPT-5.2', accountDefault: true }),
        makeModel(slot2, 'gpt-5.4', { name: 'GPT-5.4' }),
        makeModel(slot2, 'gpt-5.1', { name: 'GPT-5.1' }),
        makeModel('anthropic', 'claude-sonnet-4', { name: 'Claude Sonnet 4' }),
        makeModel('anthropic', 'claude-haiku-4', { name: 'Claude Haiku 4' })
      ]
      const resetDual = (overSettings = {}) => {
        patches.length = 0
        mod.useStore.setState({
          ...mod.useStore.getInitialState(),
          models: dualModels,
          authProviders: [
            { id: 'openai-codex', name: 'ChatGPT', kind: 'subscription', status: 'ready', authKey: '', envVar: '', inAppLogin: true },
            { id: 'anthropic', name: 'Anthropic', kind: 'api_key', status: 'ready', authKey: 'anthropic', envVar: '' }
          ],
          settings: {
            cwd: 'C:/work',
            projects: [],
            modelProviderOrder: ['openai-codex', 'anthropic'],
            modelFavorites: [
              { provider: 'openai-codex', id: 'gpt-5.4' },
              { provider: slot1, id: 'gpt-5.4', name: 'GPT-5.4' },
              { provider: 'anthropic', id: 'claude-sonnet-4', name: 'Claude Sonnet 4' }
            ],
            modelHidden: [
              { provider: 'openai-codex', id: 'gpt-5.1' },
              { provider: slot1, id: 'gpt-5.1' },
              { provider: 'anthropic', id: 'claude-haiku-4' }
            ],
            ...overSettings
          }
        })
      }

      // 迁移前旧隐藏键和编号账号收藏键可以并存，展开后指向同一项。
      resetDual({
        modelFavorites: [{ provider: slot1, id: 'gpt-5.2' }],
        modelHidden: [{ provider: 'openai-codex', id: 'gpt-5.2' }]
      })
      renderVisibility()
      const favoriteSwitch = switches.find(item => item.label.includes('GPT-5.2'))
      ok(favoriteSwitch?.checked && favoriteSwitch.disabled, '设置页的收藏项锁定为可见')
      const options = readAdapter().modelOptionsByInstance.get(slot1)
      ok(options?.some(item => item.slug === 'gpt-5.2'), '旧隐藏记录不能让设置中锁定可见的收藏从选择器消失', JSON.stringify(options))

      // 选择器侧：兼容旧隐藏记录、去重旧+新收藏、双号按 resolveLegacyChoice 仅对应默认账号
      resetDual()
      const pickerDual = readAdapter()
      const slot1Slugs = (pickerDual.modelOptionsByInstance.get(slot1) ?? []).map((m) => m.slug)
      const slot2Slugs = (pickerDual.modelOptionsByInstance.get(slot2) ?? []).map((m) => m.slug)
      ok(pickerDual.favorites.length === 2, '选择器侧对旧+新重复收藏去重', JSON.stringify(pickerDual.favorites))
      ok(!slot1Slugs.includes('gpt-5.1') && slot1Slugs.includes('gpt-5.4'), '选择器侧按旧隐藏记录隐藏默认账号对应模型', slot1Slugs.join(','))
      ok(slot2Slugs.includes('gpt-5.1') && !pickerDual.favoriteKeys.has(JSON.stringify([slot2, 'gpt-5.4'])),
        '双账号同时存在时旧记录只对应 accountDefault 账号，不影响二号账号', slot2Slugs.join(','))

      // 选择器侧取消收藏写回：不残留旧键也不丢其他供应商收藏
      pickerDual.toggleFavorite(slot1, 'gpt-5.4')
      await new Promise((r) => setTimeout(r, 10))
      const favAfterPicker = patches.at(-1)?.modelFavorites ?? []
      ok(favAfterPicker.length === 1 && favAfterPicker[0].provider === 'anthropic' && favAfterPicker[0].id === 'claude-sonnet-4',
        '选择器取消旧收藏后不留旧记录也不丢其他供应商记录', JSON.stringify(favAfterPicker))

      // 设置 → 模型：识别旧收藏与旧隐藏、星标点亮、受收藏保护、写回无重复且不丢其他供应商
      resetDual({
        modelFavorites: [
          { provider: 'openai-codex', id: 'gpt-5.4' },
          { provider: 'anthropic', id: 'claude-sonnet-4', name: 'Claude Sonnet 4' }
        ],
        modelHidden: [
          { provider: 'openai-codex', id: 'gpt-5.1' },
          { provider: 'anthropic', id: 'claude-haiku-4' }
        ]
      })
      renderVisibility()
      const slot1Star = clicks.find((c) => c.label.includes('GPT-5.4'))
      const slot1HiddenSwitch = switches.find((s) => s.label.includes('GPT-5.1'))
      const slot2HiddenSwitch = switches.filter((s) => s.label.includes('GPT-5.1'))[1]
      ok(slot1Star?.pressed === true, '设置页将旧 openai-codex 收藏识别为默认账号已收藏', JSON.stringify(slot1Star))
      ok(slot1HiddenSwitch?.checked === false && slot2HiddenSwitch?.checked === true,
        '设置页将旧 openai-codex 隐藏记录仅映射到默认账号', JSON.stringify({ slot1HiddenSwitch, slot2HiddenSwitch }))

      // 设置页取消旧收藏：写回去掉旧键且保留 anthropic，不留一旧一新
      slot1Star.onClick()
      await new Promise((r) => setTimeout(r, 10))
      const favAfterSettings = patches.at(-1)?.modelFavorites ?? []
      ok(favAfterSettings.length === 1 && favAfterSettings[0].provider === 'anthropic',
        '设置页取消旧收藏后不残留旧键也不丢其他供应商记录', JSON.stringify(favAfterSettings))

      // 设置页整组隐藏默认账号：旧收藏受保护不被隐藏，写回无旧键重复且保留 anthropic 隐藏记录
      resetDual({
        modelFavorites: [
          { provider: 'openai-codex', id: 'gpt-5.4' },
          { provider: 'anthropic', id: 'claude-sonnet-4', name: 'Claude Sonnet 4' }
        ],
        modelHidden: [
          { provider: 'openai-codex', id: 'gpt-5.1' },
          { provider: 'anthropic', id: 'claude-haiku-4' }
        ]
      })
      renderVisibility()
      const groupSwitch = switches[0]
      groupSwitch.onChange(false)
      await new Promise((r) => setTimeout(r, 10))
      const hiddenAfterGroup = patches.at(-1)?.modelHidden ?? []
      const hiddenKeys = hiddenAfterGroup.map((m) => `${m.provider}/${m.id}`)
      ok(
        !hiddenKeys.includes(`${slot1}/gpt-5.4`) &&
        !hiddenKeys.some((k) => k.startsWith('openai-codex/')) &&
        hiddenKeys.includes(`${slot1}/gpt-5.1`) &&
        hiddenKeys.includes(`${slot1}/gpt-5.2`) &&
        hiddenKeys.includes('anthropic/claude-haiku-4') &&
        new Set(hiddenKeys).size === hiddenKeys.length,
        '设置页整组隐藏时保护旧收藏、去重并迁移旧隐藏键且保留其他供应商隐藏记录',
        hiddenKeys.join(',')
      )
    } finally {
      delete globalThis.__modelTestClicks
      delete globalThis.__modelTestSwitches
      Object.assign(globalThis, prevGlobals)
      await rm(dir, { recursive: true, force: true })
    }
  }
})

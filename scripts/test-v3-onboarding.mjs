import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { importTestBundle } from './lib/test-bundle.mjs'

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url))

async function loadTs(rel) {
  return importTestBundle({ entryPoints: [here(rel)] })
}

const model = await loadTs('../src/renderer/src/features/onboarding/onboarding-model.ts')
const {
  ONBOARDING_STEP_IDS,
  ONBOARDING_STEP_COUNT,
  ONBOARDING_STEPS,
  clampStepIndex,
  isFirstStep,
  isLastStep,
  isSkippableStep,
  nextStepIndex,
  prevStepIndex,
  stepAt,
  stepIndexOf,
  stepProgress
} = model

assert.deepEqual([...ONBOARDING_STEP_IDS], ['welcome', 'auth', 'alerts', 'start'], '四步顺序：欢迎 / 连接模型 / 提醒 / 开始')
assert.equal(ONBOARDING_STEP_COUNT, 4, '步数与步骤条一致')
assert.deepEqual(
  ONBOARDING_STEPS.filter((step) => step.skippable).map((step) => step.id),
  ['auth', 'alerts'],
  '连接模型与提醒可以稍后再说'
)
assert.equal(isSkippableStep(stepIndexOf('welcome')), false, '欢迎页不算可跳过')

assert.equal(stepIndexOf('alerts'), 2, '步骤名 → 索引')
assert.equal(stepIndexOf('nope'), -1, '未知步骤返回 -1，界面不会误认')
assert.equal(stepAt(99).id, 'start', '越界索引夹到最后一步')
assert.equal(stepAt(-3).id, 'welcome', '负索引夹到第一步')
assert.equal(clampStepIndex(Number.NaN), 0, 'NaN 归零')
assert.equal(clampStepIndex(-1), 0, '未知步骤的索引 -1 被夹回首步，界面不会全隐藏')
assert.equal(nextStepIndex(3), 3, '最后一步不能再往后')
assert.equal(prevStepIndex(0), 0, '第一步不能再往前')
assert.equal(nextStepIndex(1), 2, '正常前进')
assert.equal(prevStepIndex(2), 1, '正常后退')
assert.equal(isFirstStep(0), true)
assert.equal(isLastStep(ONBOARDING_STEP_COUNT - 1), true)
assert.deepEqual(stepProgress(0), { n: 1, total: 4 }, '进度从 1 起')
assert.deepEqual(stepProgress(3), { n: 4, total: 4 }, '最后一步进度')

assert.equal(model.themeChoiceOf({ theme: 'light', darkStyle: 'oled' }), 'light', '浅色优先于深色子模式')
assert.equal(model.themeChoiceOf({ theme: 'dark', darkStyle: 'oled' }), 'oled', '深色 + OLED 子模式')
assert.equal(model.themeChoiceOf({ theme: 'dark' }), 'dark', '深色默认中性灰')
assert.equal(model.themeChoiceOf(null), 'dark', '设置未就绪按深色显示')
assert.equal(model.themeChoiceOf({ theme: 'light', themeFollowSystem: true }), null, '跟随系统时没有手动选中的主题')
assert.deepEqual(model.themePatch('light'), { theme: 'light', themeFollowSystem: false }, '选浅色不改深色子模式')
assert.deepEqual(model.themePatch('dark'), { theme: 'dark', darkStyle: 'gray', themeFollowSystem: false }, '选深色写回中性灰')
assert.deepEqual(model.themePatch('oled'), { theme: 'dark', darkStyle: 'oled', themeFollowSystem: false }, '选 OLED 写深色 + oled')

const providers = ['openai', 'deepseek', 'groq', 'google'].map((id) => ({ id }))
const ordered = model.orderKeyProviders(providers, ['deepseek', 'missing', 'openai'])
assert.deepEqual(ordered.featured.map((p) => p.id), ['deepseek', 'openai'], '推荐服务按推荐顺序，缺席的跳过')
assert.deepEqual(ordered.rest.map((p) => p.id), ['groq', 'google'], '其余服务保持原顺序')
for (const lang of ['zh-CN', 'en-US']) {
  assert.ok(model.FEATURED_KEY_PROVIDERS[lang].length > 0, `${lang} 有推荐的 API Key 服务`)
}

const memo = new Map()
globalThis.localStorage = {
  getItem: (key) => (memo.has(key) ? memo.get(key) : null),
  setItem: (key, value) => memo.set(key, String(value)),
  removeItem: (key) => memo.delete(key)
}
const state = await loadTs('../src/renderer/src/features/onboarding/onboarding-state.ts')
assert.equal(state.ONBOARDED_STORAGE_KEY, 'yan.onboarded', '沿用主区同一个键')
assert.equal(state.hasSeenOnboarding(), false, '初始没看过')
assert.equal(state.shouldAutoWizard(), true, '没看过就自动打开')
state.markOnboarded()
assert.equal(memo.get('yan.onboarded'), String(state.ONBOARDING_REVISION), '标记写入当前引导版本')
assert.equal(state.hasSeenOnboarding(), true)
assert.equal(state.shouldAutoWizard(), false, '看过之后不再自动打开')
memo.set('yan.onboarded', '1')
assert.equal(state.shouldAutoWizard(), true, '看过旧版引导的用户升级后再弹一次')
memo.set('yan.onboarded', String(state.ONBOARDING_REVISION + 1))
assert.equal(state.shouldAutoWizard(), false, '更新的引导版本标记不会被降级弹出')
state.resetOnboarded()
assert.equal(state.shouldAutoWizard(), true, '清掉标记后可重新打开')
delete globalThis.localStorage
assert.equal(state.hasSeenOnboarding(), false, '没有存储时按没看过处理')
assert.doesNotThrow(() => state.markOnboarded(), '无存储时标记不抛错')

const wizard = readFileSync(here('../src/renderer/src/features/onboarding/OnboardingWizard.tsx'), 'utf8')
const connect = readFileSync(here('../src/renderer/src/features/onboarding/QuickConnect.tsx'), 'utf8')
assert.ok(![wizard, connect].some((source) => source.includes('window.yan') || /auth\.json/.test(source)), '引导不直接调 IPC、不读凭证文件，登录与填 Key 只走设置页共用的 useProviderAuth')
assert.ok(connect.includes("from '../settings/models/provider-auth'"), '快速接入复用设置页的登录逻辑')

console.log('v3 首次引导模块：步骤模型、看过标记检查通过')

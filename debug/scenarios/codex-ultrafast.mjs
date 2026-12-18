export const meta = { description: 'Codex 速度菜单：标准、快速、极速与目录不支持时的回退（模拟能力）' }

export async function openSpeedDemo(cdp) {
  await cdp.evaluate(`window.__yanStore.getState().patchSettings({
    lang: 'zh-CN', fastMode: false, modelFavorites: [
      { provider: 'openai-codex', id: 'gpt-6.2-sol' },
      { provider: 'openai-codex', id: 'gpt-6.2-astra' }
    ]
  })`)
  await cdp.evaluate(`(() => {
    const models = ['sol', 'astra'].map((id, i) => ({
      provider: 'openai-codex', api: 'openai-codex-responses', id: 'gpt-6.2-' + id,
      name: 'GPT-6.2 ' + (i ? 'Astra' : 'Sol') + ' · 演示', reasoning: true,
      contextWindow: 500000, maxTokens: 32000, ultrafastSupported: true
    }))
    window.__yanStore.setState(s => ({
      models,
      session: {
        ...s.session, model: models[0], thinkingLevel: 'high',
        thinkingLevelsStatus: 'known', availableThinkingLevels: ['low', 'medium', 'high', 'xhigh']
      }
    }))
    document.querySelector('[data-chat-provider-model-picker]').click()
  })()`)
}

export default async function run({ cdp, check, waitFor, sleep, shot }) {
  await openSpeedDemo(cdp)
  const item = (speed) => `document.querySelector('[data-testid="speed-${speed}"]')`
  const selected = (speed) => `${item(speed)}?.getAttribute('aria-checked') === 'true'`
  await waitFor(selected('standard'))
  const widths = () => cdp.evaluate(`Array.from(document.querySelectorAll('.composer-model-menu__speed [role="radio"]'), el => el.getBoundingClientRect().width)`)
  await sleep(400)
  const initial = await widths()
  check('速度三档等宽', initial.length === 3 && Math.max(...initial) - Math.min(...initial) < 0.1, initial)
  for (const [speed, pref] of [['fast', true], ['ultrafast', 'ultrafast'], ['standard', false]]) {
    await cdp.evaluate(`${item(speed)}.click()`)
    await waitFor(selected(speed))
    const actual = await widths()
    check(`${speed} 切换后各档宽度不变`, initial.every((w, i) => w === actual[i]), actual)
    check(`${speed} 写入速度偏好`, await cdp.evaluate(`(window.__yanStore.getState().settings.fastMode ?? false) === ${JSON.stringify(pref)}`))
    if (speed === 'fast') {
      await sleep(400)
      await shot('fast')
    }
    if (speed === 'ultrafast') {
      await sleep(400)
      await shot('ultrafast')
      check('菜单和输入框各显示一枚增强的极速闪电', await cdp.evaluate(`(() => {
        const badges = [...document.querySelectorAll('[data-composer-fast-badge][data-ultra]')]
        return badges.length >= 2 && badges.every(el => el.querySelectorAll('svg').length === 1 &&
          Number(getComputedStyle(el.querySelector('svg')).scale) > 1)
      })()`))
      await cdp.evaluate(`window.__yanStore.setState(s => ({ session: { ...s.session, model: { ...s.session.model, ultrafastSupported: false } } }))`)
      await waitFor(selected('standard'))
      check('目录不支持时禁用极速', await cdp.evaluate(`${item(speed)}.getAttribute('aria-disabled') === 'true' || ${item(speed)}.hasAttribute('data-disabled')`))
      await cdp.evaluate(`window.__yanStore.setState(s => ({ session: { ...s.session, model: { ...s.session.model, ultrafastSupported: true } } }))`)
      await waitFor(selected('ultrafast'))
    }
  }
}

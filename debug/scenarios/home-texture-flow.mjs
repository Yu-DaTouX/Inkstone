import { click, setTheme } from '../lib/review-kit.mjs'

export const meta = { description: '动态网点顺纹风格：设置切换、刷新保留、内置及自选图片、停动和会话回退' }

const host = '[data-testid="v3-home-dither"] .v3-home-shader'
const setting = '[data-setting-id="appearance-home-flow-style"]'
const option = (style) => `[data-testid="v3-home-flow-${style}"]`
const appearance = `({ mode: 'dither', image: 'builtin:blossom', flowImage: true })`

export default async function run({ cdp, box, check, waitFor, sleep, shot, newSession, turn, fake }) {
  const ev = (expr) => cdp.evaluate(expr)
  const setBg = (expr) => ev(`(() => {
    const key = 'yan:home-background';
    localStorage.setItem(key, JSON.stringify(${expr}));
    window.dispatchEvent(new StorageEvent('storage', { key }));
  })()`)
  const stored = (style) => `JSON.parse(localStorage.getItem('yan:home-background')).flowStyle === '${style}'`
  const isVariant = (variant) => {
    const motion = `document.querySelector(${JSON.stringify(host)})?.dataset.homeImageMotion`
    const test = variant ? `${motion} === '${variant}'` : `!${motion}`
    return `(${test}) && !!document.querySelector(${JSON.stringify(host)})?.paperShaderMount`
  }
  const open = async () => {
    await ev(`window.__yanStore.getState().openSettings('appearance')`)
    await waitFor(`!!document.querySelector(${JSON.stringify(option('texture'))})`)
  }
  const close = () => ev(`window.__yanStore.getState().closeSettings()`)
  const select = async (style) => {
    await open()
    await click(cdp, option(style))
    await waitFor(stored(style))
  }
  const focus = (enabled) => ev(`document.hasFocus = () => ${enabled}; window.dispatchEvent(new Event('${enabled ? 'focus' : 'blur'}'))`)
  const frame = async () => (await cdp.call('Page.captureScreenshot', { format: 'png' })).result?.data
  const captureMotion = async (variant) => {
    if (process.env.YAN_HOME_FLOW_RECORD !== '1') return
    await focus(false)
    for (let i = 0; i < 36; i++) {
      await ev(`document.querySelector(${JSON.stringify(host)}).paperShaderMount.setFrame(${i * 1000 / 12 * .7})`)
      await shot(`${variant}-motion-${String(i).padStart(2, '0')}`)
    }
    await focus(true)
  }

  await newSession(box.project)
  await focus(true)
  await setTheme(cdp, 'dark')
  await setBg(appearance)
  await waitFor(isVariant('wave'))
  await sleep(700)
  check('没有保存风格的旧配置仍用原版波形', await ev(isVariant('wave')))
  await shot('a-wave-dark')
  await captureMotion('a')

  await select('texture')
  const selected = `!!document.querySelector(${JSON.stringify(`${option('texture')}[data-selected]`)}) && ${stored('texture')}`
  await waitFor(selected)
  check('设置中能选中顺纹并写入本机偏好', await ev(selected))
  await ev(`document.querySelector(${JSON.stringify(setting)})?.scrollIntoView({ block: 'center', behavior: 'instant' })`)
  await sleep(300)
  await shot('texture-flow-settings')
  await close()
  await waitFor(isVariant('texture'))
  await sleep(600)
  const first = await frame()
  await sleep(700)
  check('顺纹随时间变化', !!first && first !== await frame())
  await shot('b-texture-dark')

  await focus(false)
  await sleep(300)
  const blurred = await frame()
  await sleep(600)
  check('失焦时静止', !!blurred && blurred === await frame())
  await focus(true)
  await ev(`document.documentElement.dataset.reduceMotion = 'true'; window.dispatchEvent(new Event('yan:reduced-motion'))`)
  await sleep(300)
  const reduced = await frame()
  await sleep(600)
  check('减弱动效时静止', !!reduced && reduced === await frame())
  await ev(`delete document.documentElement.dataset.reduceMotion; window.dispatchEvent(new Event('yan:reduced-motion'))`)
  await captureMotion('b')

  await setTheme(cdp, 'light')
  await sleep(650)
  await shot('b-texture-light')
  await cdp.call('Page.reload')
  await sleep(1000)
  await waitFor('!!window.__yanStore')
  await newSession(box.project)
  await focus(true)
  await waitFor(isVariant('texture'))
  check('重载后空白首页仍用顺纹', await ev(`${stored('texture')} && ${isVariant('texture')}`))

  await select('dither')
  await close()
  await waitFor(isVariant('wave'))
  check('可切回原版抖动', await ev(isVariant('wave')))
  await select('halftone')
  await close()
  await waitFor(isVariant())
  check('圆点仍走原有渲染', await ev(`${stored('halftone')} && ${isVariant()}`))

  await select('texture')
  await close()
  await waitFor(isVariant('texture'))
  const customImage = await ev(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 280; canvas.height = 180;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#213143'; ctx.fillRect(0, 0, 280, 180);
    for (let i = 0; i < 7; i++) {
      ctx.fillStyle = i % 2 ? '#b3d3ed' : '#60b6c0';
      ctx.beginPath(); ctx.ellipse(100 + i * 22, 120 - i * 13, 36, 10, -.7, 0, 2 * Math.PI); ctx.fill();
    }
    return canvas.toDataURL('image/png');
  })()`)
  await setBg(`{ ...${appearance}, flowStyle: 'texture', image: ${JSON.stringify(customImage)} }`)
  const customTexture = `${isVariant('texture')} && document.querySelector(${JSON.stringify(host)})?.paperShaderMount?.providedUniforms?.u_image?.src === ${JSON.stringify(customImage)}`
  await waitFor(customTexture)
  check('自选图片也能载入顺纹', await ev(customTexture))
  await open()
  await click(cdp, '[data-testid="v3-home-bg-remove"]')
  check('无图片时不显示图片风格选项', await ev(`!document.querySelector(${JSON.stringify(setting)})`))
  await click(cdp, '[data-testid="v3-home-bg-blossom"]')
  await close()
  await waitFor(isVariant('texture'))
  check('换回花簇会保留顺纹偏好', await ev(`${stored('texture')} && ${isVariant('texture')}`))

  if (!fake) throw new Error('会话验证只允许本地夹具')
  await turn('进入会话')
  await waitFor(isVariant('wave'))
  check('会话里用原版抖动，不修改已选风格', await ev(`${stored('texture')} && ${isVariant('wave')}`))
  await newSession(box.project)
  await waitFor(isVariant('texture'))
  check('回到空白首页恢复顺纹', await ev(isVariant('texture')))
}

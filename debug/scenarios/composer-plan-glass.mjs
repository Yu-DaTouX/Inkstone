import { click, setTheme } from '../lib/review-kit.mjs'

export const meta = { description: '验证计划条收起或展开时，输入框仍能透出并模糊背后的内容' }

const plan = '[data-testid="plan-card"]'
const toggle = '[data-testid="plan-card-toggle"]'

async function takeSamples(cdp) {
  const clip = await cdp.evaluate(`(() => {
    const r = document.querySelector('.v3-composer .t3-composer-main').getBoundingClientRect();
    const parent = document.querySelector('.v3-composer').parentElement;
    const origin = parent.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    let backing = document.querySelector('#composer-glass-test-backing');
    if (!backing) {
      backing = document.createElement('div');
      backing.id = 'composer-glass-test-backing';
      backing.setAttribute('aria-hidden', 'true');
      parent.insertBefore(backing, document.querySelector('.v3-composer'));
    }
    Object.assign(backing.style, { position: 'absolute', pointerEvents: 'none', zIndex: '3',
      left: (x - origin.left - 160) + 'px', top: (y - origin.top - 210) + 'px', width: '320px', height: '310px',
      background: 'linear-gradient(90deg, #000 50%, #fff 50%)' });
    return { x, y };
  })()`)
  const { result } = await cdp.call('Page.captureScreenshot', { format: 'png' })
  return cdp.evaluate(`(async () => {
    const img = new Image();
    img.src = ${JSON.stringify(`data:image/png;base64,${result.data}`)};
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width; canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const x = Math.round(${clip.x} * img.width / innerWidth);
    const y = Math.round(${clip.y} * img.height / innerHeight);
    const lum = (at) => {
      const { data } = ctx.getImageData(x + at, y - 2, 4, 4);
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
      return Math.round(sum / (data.length / 4));
    };
    return { across: lum(56) - lum(-60), atEdge: lum(1) - lum(-5) };
  })()`)
}

function confirmGlass(check, label, { across, atEdge }) {
  check(`${label}：仍可看到输入框背后的明暗差`, across > 12, { across })
  check(`${label}：明暗交界被模糊，而不是生硬切开`, atEdge > 0 && atEdge < across * .65, { atEdge, across })
}

export default async function run({ cdp, check, waitFor, shot, newSession }) {
  await newSession()
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false })
  await setTheme(cdp, 'light')
  await waitFor(`!!document.querySelector('.v3-composer .t3-composer-main')`)
  confirmGlass(check, '浅色 / 无计划条', await takeSamples(cdp))
  await shot('light-no-plan')
  await cdp.evaluate(`window.__yanStore.setState({ todos: [{ text: '核对输入框叠层', done: false }, { text: '复查浅色和深色主题', done: false }, { text: '验证展开后的样式', done: false }] })`)
  await waitFor(`!!document.querySelector(${JSON.stringify(plan)})`)
  if (await cdp.evaluate(`document.querySelector(${JSON.stringify(toggle)})?.getAttribute('aria-expanded') === 'true'`)) await click(cdp, toggle)
  confirmGlass(check, '浅色 / 计划条收起', await takeSamples(cdp))
  await shot('light-plan-collapsed')
  await click(cdp, toggle)
  await waitFor(`document.querySelector(${JSON.stringify(toggle)})?.getAttribute('aria-expanded') === 'true'`)
  confirmGlass(check, '浅色 / 计划条展开', await takeSamples(cdp))
  await shot('light-plan-expanded')
  await setTheme(cdp, 'dark')
  confirmGlass(check, '深色 / 计划条展开', await takeSamples(cdp))
  await shot('dark-plan-expanded')
}

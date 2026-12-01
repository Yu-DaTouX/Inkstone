import { click, press } from '../lib/review-kit.mjs'

export const meta = { observation: true, description: '主题截图矩阵：浅色、深色、OLED 黑 × 首页、对话、模型弹层、设置外观页；窗口材质取 THEME_MATRIX_GLASS（默认 side）；只用夹具，供改版前后对比' }

const MESSAGES = [
  { id: 'tm-u1', role: 'user', text: '帮我看看导出脚本为什么会覆盖旧文件，顺便跑一下测试。' },
  {
    id: 'tm-a1',
    role: 'assistant',
    text: '原因在 `writeExport()`：它没有检查目标文件是否存在。改成下面这样：\n\n```ts\nexport async function writeExport(path: string, data: string) {\n  if (await exists(path)) throw new Error(`已存在：${path}`)\n  await writeFile(path, data, \'utf8\')\n}\n```\n\n| 用例 | 结果 |\n| --- | --- |\n| 新文件 | 通过 |\n| 同名文件 | 报错，不覆盖 |\n\n> 旧行为会静默覆盖，**升级后需要手动确认**。',
    toolCalls: [
      { id: 'tm-t1', name: 'bash', args: { command: 'npm test -- export' }, output: '2 passed', status: 'ok' },
      { id: 'tm-t2', name: 'read', args: { path: 'src/export.ts' }, output: 'export async function writeExport', status: 'ok' }
    ]
  },
  { id: 'tm-u2', role: 'user', text: '好的，再把说明写进 README。' }
]

export default async function run({ cdp, waitFor, sleep, newSession, shot, log }) {
  const ev = (expr) => cdp.evaluate(expr)
  const glass = process.env.THEME_MATRIX_GLASS || 'side'
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1480, height: 900, deviceScaleFactor: 1, mobile: false })
  await newSession()
  await ev(`window.__yanStore.getState().patchSettings({lang:'zh-CN',promptSuggestions:false,reduceMotion:true,windowGlass:${JSON.stringify(glass)}})`)
  const modes = [['light', 'light', 'gray'], ['dark', 'dark', 'gray'], ['oled', 'dark', 'oled']]
  for (const [name, theme, darkStyle] of modes) {
    await ev(`window.__yanStore.getState().patchSettings({theme:${JSON.stringify(theme)}})`)
    await ev(`window.__yanStore.getState().patchSettings({darkStyle:${JSON.stringify(darkStyle)}})`).catch(() => log('不支持 darkStyle，跳过'))
    await waitFor(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`)
    await ev(`window.__yanStore.setState(s => ({ messages: [], session: { ...s.session, isAgentRunning: false, isStreaming: false }, historyLoading: false, switchLoading: false }))`)
    await sleep(500)
    await shot(`${glass}-${name}-home`)
    await ev(`window.__yanStore.setState(s => ({ messages: ${JSON.stringify(MESSAGES)}, session: { ...s.session, isAgentRunning: false, isStreaming: false }, historyLoading: false, switchLoading: false }))`)
    await waitFor(`!!document.querySelector('.v3-conv [data-turn-id="tm-a1"]')`, 12000)
    await sleep(500)
    await shot(`${glass}-${name}-chat`)
    await click(cdp, '[data-chat-provider-model-picker]')
    await waitFor(`!!document.querySelector('.t3-model-popover')`, 12000)
    await sleep(300)
    await shot(`${glass}-${name}-model-popover`)
    await press(cdp, 'Escape')
    await ev(`window.__yanStore.getState().openSettings()`)
    await waitFor(`!!document.querySelector('.ui-settings-modal')`, 12000)
    await click(cdp, '[data-testid="v3-settings-nav-appearance"]').catch(() => log('没有外观导航项'))
    await sleep(500)
    await shot(`${glass}-${name}-settings`)
    await press(cdp, 'Escape')
    await waitFor(`!document.querySelector('.ui-settings-modal')`, 12000)
  }
}

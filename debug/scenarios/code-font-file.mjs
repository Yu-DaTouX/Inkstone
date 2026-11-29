import { copyFile, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { root } from '../lib/env.mjs'

export const meta = { description: '从文件加载代码字体：TTF/WOFF2 即时应用到代码和终端，无效文件不覆盖，重载后仍保存' }

const fileInput = '[data-testid="v3-code-font-file-input"]'
const fileSetting = '[data-setting-id="appearance-font-code-file"]'
const familyExpr = `getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim()`

const contains = (value, needle) => value.toLowerCase().includes(needle.toLowerCase())

export default async function run({ cdp, box, runDir, check, waitFor, shot, sleep, newSession }) {
  const ev = (expr) => cdp.evaluate(expr)
  const ttf = join(runDir, 'KaTeX-Typewriter.ttf')
  const woff = join(runDir, 'Inter.woff2')
  const malformed = join(runDir, 'Malformed.ttf')
  await copyFile(join(root, 'node_modules/katex/dist/fonts/KaTeX_Typewriter-Regular.ttf'), ttf)
  await copyFile(join(root, 'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'), woff)
  const whole = await readFile(ttf)
  await writeFile(malformed, whole.subarray(0, 300))
  await newSession(box.project)
  const text = '字体样本\n\n```ts\nconst fontSample = "V r g Q 0 1"\n```'
  await ev(`window.__yanStore.setState({ messages: [
    { id: 'font-user', role: 'user', text: '显示代码块', timestamp: 1 },
    { id: 'font-assistant', role: 'assistant', text: ${JSON.stringify(text)}, timestamp: 2 }
  ], historyLoading: false, switchLoading: false })`)
  await waitFor(`!!document.querySelector('.v3-code pre')`)
  await ev(`(() => {
    window.__terminalFonts = new Set()
    const descriptor = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'font')
    Object.defineProperty(CanvasRenderingContext2D.prototype, 'font', {
      ...descriptor,
      set(font) {
        if (typeof font === 'string' && font.includes('Inkstone Code File')) window.__terminalFonts.add(font)
        descriptor.set.call(this, font)
      }
    })
    return window.__yanRightPanel.getState().open({ id: 'terminal', kind: 'terminal' })
  })()`)
  await waitFor(`document.querySelector('[data-testid="terminal-pane"]')?.dataset.phase === 'ready'`)
  const localTerminal = await ev(`window.yan.terminal.list().then((terms) => terms.find((term) => term.alive)?.id)`)
  const open = async () => {
    await ev(`window.__yanStore.getState().openSettings('appearance')`)
    await waitFor(`!!document.querySelector(${JSON.stringify(fileInput)}) && !document.querySelector(${JSON.stringify(fileInput)})?.closest('[inert]')`)
  }
  const close = () => ev('window.__yanStore.getState().closeSettings()')
  await ev(`window.__yanStore.getState().patchSettings({ fontCode: 'custom', fontCodeCustom: 'Consolas', lang: 'zh-CN' })`)
  await waitFor(`(${familyExpr}).startsWith('"Consolas"')`)
  const initialFamily = await ev(familyExpr)
  const proseExpr = `getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim()`
  const initialProse = await ev(proseExpr)
  await cdp.call('DOM.enable')
  await cdp.call('CSS.enable')
  const getNode = async (selector) => {
    const { result: { root: document } } = await cdp.call('DOM.getDocument')
    const { result: { nodeId } } = await cdp.call('DOM.querySelector', { nodeId: document.nodeId, selector })
    return nodeId
  }
  const select = async (file) => {
    const nodeId = await getNode(fileInput)
    const response = await cdp.call('DOM.setFileInputFiles', { files: [file], nodeId })
    if (response.error) throw new Error(response.error.message)
  }
  const selected = async (name) => waitFor(`document.querySelector(${JSON.stringify(fileSetting)})?.textContent.includes(${JSON.stringify(name)}) && (${familyExpr}).startsWith('"Inkstone Code File')`)
  await open()
  await select(malformed)
  await waitFor(`document.querySelector(${JSON.stringify(fileSetting)})?.textContent.includes('无法加载')`, 12000)
  const rejected = await ev(`({ family: ${familyExpr}, row: document.querySelector(${JSON.stringify(fileSetting)})?.textContent ?? '', notices: window.__yanStore.getState().notices.map((notice) => notice.text) })`)
  check('损坏字体不会替换当前字体', rejected.family === initialFamily && rejected.row.includes('无法加载'), rejected)
  await select(ttf)
  await selected('KaTeX-Typewriter.ttf')
  const firstFamily = await ev(familyExpr)
  check('TTF 即时覆盖系统代码字体，不改阅读字体', firstFamily !== initialFamily && (await ev(proseExpr)) === initialProse, firstFamily)
  await close()
  await waitFor(`window.__terminalFonts?.size > 0`)
  check('同一个已打开的终端接收新的字体，无需重连', localTerminal && (await ev(`window.yan.terminal.list().then((terms) => terms.find((term) => term.alive)?.id)`)) === localTerminal)
  const codeFonts = async () => {
    const found = await ev(`(() => {
      const pre = [...document.querySelectorAll('.v3-code pre')].find((node) => node.textContent.includes('fontSample'))
      if (!pre) return null
      pre.id = 'font-file-check'
      return { family: getComputedStyle(pre).fontFamily, monoVar: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim(), ancestors: (() => { const out = []; for (let node = pre.parentElement; node && out.length < 6; node = node.parentElement) out.push(node.className || node.tagName); return out })() }
    })()`)
    if (!found) throw new Error('找不到消息代码块')
    const nodeId = await getNode('#font-file-check')
    const { result } = await cdp.call('CSS.getPlatformFontsForNode', { nodeId })
    return { ...found, fonts: result?.fonts ?? [] }
  }
  const ttfFonts = await codeFonts()
  check('消息代码块由 Chromium 实际使用 TTF 字形', ttfFonts.family.startsWith('"Inkstone Code File') && ttfFonts.fonts.some((font) => font.isCustomFont && contains(font.postScriptName, 'KaTeX_Typewriter')), ttfFonts)
  await open()
  await select(woff)
  await selected('Inter.woff2')
  check('WOFF2 能即时更换 TTF', (await ev(familyExpr)) !== firstFamily)
  await rename(woff, join(runDir, 'source-moved.woff2'))
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 1, mobile: false })
  await ev(`document.querySelector(${JSON.stringify(fileSetting)})?.scrollIntoView({ block: 'center' })`)
  await sleep(500)
  const overflow = await ev(`(() => {
    const node = document.querySelector('.ui-settings__content')
    if (!node) return null
    const wide = [...node.querySelectorAll('*')].filter((el) => el.scrollWidth > el.clientWidth + 1).slice(0, 6).map((el) => (el.className || el.tagName) + ':' + el.scrollWidth + '/' + el.clientWidth)
    return { scroll: node.scrollWidth, client: node.clientWidth, wide }
  })()`)
  check('640px 外观设置无横向溢出', !!overflow && overflow.scroll <= overflow.client, overflow)
  await shot('code-font-file-narrow')
  await cdp.call('Emulation.clearDeviceMetricsOverride')
  await cdp.call('Page.reload')
  await sleep(1500)
  await waitFor(`!!window.__yanStore`)
  await waitFor(`s.settings?.fontCode === 'custom' && (${familyExpr}).startsWith('"Inkstone Code File')`, 60000)
  await open()
  const afterReload = await ev(`({ row: document.querySelector(${JSON.stringify(fileSetting)})?.textContent ?? '', family: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim(), remove: !!document.querySelector('[data-testid="v3-code-font-file-remove"]'), faces: [...document.fonts].map((face) => face.family) })`)
  check('源文件移走后，重载仍使用保存到应用档案的字体', afterReload.family.startsWith('"Inkstone Code File') && afterReload.row.includes('Inter.woff2'), afterReload)
  await ev(`document.querySelector('[data-testid="v3-code-font-file-remove"]').click()`)
  await waitFor(`(${familyExpr}).startsWith('"Consolas"') && !document.querySelector('[data-testid="v3-code-font-file-remove"]')`)
  check('改用系统字体恢复原来的自定义字体名', true)
  await ev(`window.__yanStore.getState().patchSettings({ fontCodeCustom: 'Helix Mono' })`)
  await waitFor(`(${familyExpr}).startsWith('"Helix Mono"')`)
  await ev(`window.__yanStore.setState({ messages: [
    { id: 'font-user-2', role: 'user', text: '显示代码块', timestamp: 1 },
    { id: 'font-assistant-2', role: 'assistant', text: ${JSON.stringify(text)}, timestamp: 2 }
  ], historyLoading: false, switchLoading: false })`)
  await waitFor(`!!document.querySelector('.v3-code pre')`)
  const helix = await codeFonts()
  check('系统字体 Helix Mono 通过自定义字体名生效', helix.fonts.some((font) => contains(font.familyName, 'Helix Mono')), helix)
  await ev(`window.__yanStore.getState().patchSettings({ fontUi: 'custom', fontUiCustom: 'Helix Mono, Inter Variable' })`)
  const stack = await ev(`(() => { const node = document.querySelector('.v3-prose') ?? document.body; return node ? getComputedStyle(node).fontFamily : '' })()`)
  const saved = await ev(`window.__yanStore.getState().settings?.fontUiCustom`)
  check('阅读字体可用逗号混用多个并保持顺序', typeof stack === 'string' && stack.startsWith('"Helix Mono", "Inter Variable"') && saved === 'Helix Mono, Inter Variable', { stack, saved })
}

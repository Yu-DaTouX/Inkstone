import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { click, press, typeText } from '../lib/review-kit.mjs'

export const meta = { description: '右栏文件页面包屑：点任一段弹出同级条目菜单，选文件在新页签打开；浅深色截图' }

export default async function run({ cdp, box, check, waitFor, sleep, shot }) {
  const ev = cdp.evaluate
  const el = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  mkdirSync(join(box.project, 'src', 'lib'), { recursive: true })
  mkdirSync(join(box.project, 'docs'), { recursive: true })
  writeFileSync(join(box.project, 'README.md'), '# readme')
  writeFileSync(join(box.project, 'package.json'), '{}')
  writeFileSync(join(box.project, 'src', 'index.ts'), 'export {}')
  writeFileSync(join(box.project, 'src', 'util.ts'), 'export {}')
  writeFileSync(join(box.project, 'src', 'lib', 'deep.ts'), 'export {}')
  writeFileSync(join(box.project, 'docs', 'guide.md'), '# guide')
  await waitFor('!!s.settings && !!s.session?.sessionId')
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1660, height: 850, deviceScaleFactor: 1, mobile: false })
  const panel = 'window.__yanRightPanel.getState()'
  await ev(`${panel}.setWidth(800); ${panel}.open({id:'files',kind:'files'})`)
  await waitFor(`!!${el('[data-testid="v3-files-search-input"] input')}`)
  await click(cdp, '[data-testid="v3-files-search-input"] input')
  await typeText(cdp, 'index.ts')
  await waitFor(`!!${el('.v3-files-result')}`)
  await press(cdp, 'Enter')
  await waitFor(`!!${el('[data-testid="v3-files-crumb-tail"]')}`)
  for (const theme of ['light', 'dark']) {
    await ev(`window.__yanStore.getState().patchSettings({ theme: '${theme}' })`)
    await sleep(300)
    await click(cdp, '[data-testid="v3-files-crumb-tail"]')
    await waitFor(`!!${el('[data-testid="v3-files-crumb-siblings"] [role^="menuitem"]')}`)
    check(`${theme}：点文件名段弹出所在目录同级条目`, await ev(`[...document.querySelectorAll('[data-testid="v3-files-crumb-siblings"] [role^="menuitem"]')].map((n) => n.textContent.trim()).slice(-3).join('|')`) === 'lib|index.ts|util.ts')
    check(`${theme}：当前项高亮`, await ev(`document.querySelector('[data-testid="v3-files-crumb-siblings"] [data-selected]')?.textContent.trim() === 'index.ts'`))
    await shot(`crumb-menu-${theme}`)
    await press(cdp, 'Escape')
    await sleep(200)
  }
  await click(cdp, '[data-testid="v3-files-crumb-root"]')
  await waitFor(`!!${el('[data-testid="v3-files-crumb-siblings"] [role^="menuitem"]')}`)
  await shot('crumb-menu-root')
  await press(cdp, 'Escape')
  await sleep(200)
  await click(cdp, '[data-testid="v3-files-crumb-tail"]')
  await waitFor(`!!${el('[data-testid="v3-files-crumb-siblings"] [role^="menuitem"]')}`)
  await press(cdp, 'u')
  await press(cdp, 'Enter')
  await waitFor(`document.querySelectorAll('[role="tab"]').length >= 2 || !!${el('[data-testid="v3-files-crumb-tail"]')}`)
  await sleep(600)
  check('选择文件后菜单关闭，并新增 util.ts 页签且保留 index.ts', await ev(`!${el('[data-testid="v3-files-crumb-siblings"]')} && [...document.querySelectorAll('[role="tab"]')].some((n) => n.textContent.includes('util.ts')) && [...document.querySelectorAll('[role="tab"]')].some((n) => n.textContent.includes('index.ts'))`))
  await shot('crumb-menu-new-tab')
}

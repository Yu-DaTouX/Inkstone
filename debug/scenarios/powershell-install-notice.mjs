import { mkdirSync } from 'node:fs'
import { evidenceDir } from '../lib/env.mjs'

export const meta = { description: 'PowerShell 7 启动提醒、设置跳转与安装指引' }

const toast = `Array.from(document.querySelectorAll('.ui-toast')).filter((node) => node.querySelector('.ui-toast__title')?.textContent.includes('PowerShell 7'))`
const row = `[data-testid="cap-pwsh-runtime"]`

export default async function run({ cdp, check, until }) {
  const tools = await cdp.evaluate('window.yan.toolchainStatus()')
  check('Windows 工具链独立返回 PowerShell 7 状态', tools.platform === 'win32' && typeof tools.pwsh?.ok === 'boolean', tools)
  check('Git 与 Bash 均可用', tools.git.ok && tools.bash.ok)
  const missing = tools.pwsh?.ok === false
  const evidence = missing ? evidenceDir('2026-12-01-powershell-install-notice') : null
  if (process.env.INKSTONE_EXPECT_PWSH !== undefined) {
    check('检测状态符合场景预期', tools.pwsh?.ok === (process.env.INKSTONE_EXPECT_PWSH === '1'))
  }
  await until(missing ? `${toast}.length > 0` : '!!s.settings', 4000)
  const count = await cdp.evaluate(`${toast}.length`)
  check(missing ? '启动只提醒一次' : '检测到 PowerShell 7 时不提醒', count === (missing ? 1 : 0), count)

  if (evidence) {
    mkdirSync(evidence, { recursive: true })
    await cdp.shot('startup-notice', evidence)
    check('提醒提供关闭按钮', await cdp.evaluate(`!!${toast}[0]?.querySelector('.ui-toast__close')`))
    await cdp.evaluate(`${toast}[0]?.querySelector('[data-testid="toast-detail"]')?.click()`)
    const opened = await until('s.settingsOpen && s.settingsTab === "git"', 4000)
    check('查看详情跳转到 Git 与命令行工具', opened)
  } else {
    await cdp.evaluate('window.__yanStore.getState().openSettings("git")')
  }
  const visible = await until(`!!document.querySelector(${JSON.stringify(row)})`, 5000)
  check('设置页显示 PowerShell 7 单独一行', visible)
  const install = await cdp.evaluate(`(() => { const node = document.querySelector(${JSON.stringify(row)}); return { command: node?.querySelector('code')?.textContent, guide: !!node?.querySelector('button') } })()`)
  check('仅未检测到时显示安装命令和官方说明入口', missing
    ? install?.command === 'winget install --id Microsoft.PowerShell --exact' && install?.guide
    : !install?.command && !install?.guide, install)
  if (evidence && visible) await cdp.shot('settings-install-guide', evidence)
}

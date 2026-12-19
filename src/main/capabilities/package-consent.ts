import { basename } from 'node:path'
import { pick } from '../../shared/ui-lang'
import { UI_TIMEOUT_APPROVAL } from '../../shared/ui-timeout'
import type { CapabilityAuthorizationChoice } from '../agent'
import type { HostUiResponse } from '../ui-requests'

export interface PackageConsentAsk {
  (request: { title: string; message: string; options: string[]; packageConsentIds: string[]; placeholder: string; timeout: number }): Promise<HostUiResponse>
}

export interface PackageConsentInput {
  title: string
  source: string
  projectId: string
  cwd: string
  digest: string
  trusted: boolean
  ask: PackageConsentAsk
  allowTrust(cwd: string): Promise<{ ok: boolean; error?: string }>
}

// 首项也是从 AskDock 切入时的焦点。只认本卡按钮的 ID，不按可输入的显示文字授权。
async function askChoice(ask: PackageConsentAsk, request: { title: string; message: string; choices: Record<string, string> }): Promise<string> {
  const packageConsentIds = Object.keys(request.choices)
  const answer = await ask({
    title: request.title,
    message: request.message,
    options: Object.values(request.choices),
    packageConsentIds,
    placeholder: '',
    timeout: UI_TIMEOUT_APPROVAL
  })
  if (answer.cancelled || answer.confirmed !== true || !answer.value || !packageConsentIds.includes(answer.value)) return 'deny'
  return answer.value
}

export async function askPackageConsent(input: PackageConsentInput): Promise<CapabilityAuthorizationChoice> {
  try {
    const choice = await askChoice(input.ask, {
      title: pick(`Agent 想装「${input.title}」`, `Agent wants to install "${input.title}"`),
      message: [
        pick('它会在你的电脑上运行代码，能读写你的文件、联网。只装你信得过的包。', 'It runs code on your computer and can read and write your files and use the network. Install only packages you trust.'),
        pick(`详情：${input.source} · 指纹 ${input.digest.slice(0, 12)}`, `Details: ${input.source} · digest ${input.digest.slice(0, 12)}`)
      ].join('\n'),
      choices: {
        deny: pick('拒绝', 'Deny'),
        allow: pick('允许', 'Allow'),
        'allow-with-lifecycle-scripts': pick('允许，并运行安装脚本（高级）', 'Allow and run install scripts (advanced)')
      }
    })
    if (choice !== 'allow' && choice !== 'allow-with-lifecycle-scripts') return 'deny'
    if (input.trusted) return choice
    const folder = basename(input.cwd) || input.cwd
    const trust = await askChoice(input.ask, {
      title: pick(`还要信任项目「${folder}」吗？`, `Also trust the project "${folder}"?`),
      message: [
        pick('装这个包需要先信任这个项目。', 'Installing this package requires trusting this project.'),
        pick('信任后，这个项目里现有和以后的 .pi 扩展、技能、设置都会自动加载，不只这一个包。只信任你自己的项目。', 'Once trusted, all existing and future .pi extensions, skills and settings in this project load automatically, not just this package. Trust only your own projects.'),
        pick(`位置：${input.cwd}`, `Folder: ${input.cwd}`)
      ].join('\n'),
      choices: {
        deny: pick('不信任，取消安装', 'Do not trust; cancel install'),
        trust: pick('信任并继续安装', 'Trust and continue')
      }
    })
    if (trust !== 'trust') return 'deny'
    const saved = await input.allowTrust(input.cwd)
    return saved.ok ? choice : 'deny'
  } catch {
    return 'deny'
  }
}

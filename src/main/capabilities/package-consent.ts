import { basename } from 'node:path'
import { pick } from '../../shared/ui-lang'
import { UI_TIMEOUT_APPROVAL } from '../../shared/ui-timeout'
import type { CapabilityAuthorizationChoice } from '../agent'

export interface PackageConsentAsk {
  (request: { title: string; message: string; options: string[]; placeholder: string; timeout: number }): Promise<{ value?: string; cancelled?: boolean }>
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

// 应用内的两步确认：先问装不装这个包，项目还没信任时再单独问要不要信任整个项目。
// 判定和原来的系统对话框一样：不信任项目就不装，安装脚本默认不跑。
export async function askPackageConsent(input: PackageConsentInput): Promise<CapabilityAuthorizationChoice> {
  const allow = pick('允许', 'Allow')
  const deny = pick('拒绝', 'Deny')
  const withScripts = pick('允许，并运行安装脚本（高级）', 'Allow and run install scripts (advanced)')
  const placeholder = pick('或告诉 Agent 换个做法（不安装）', 'Or tell the Agent to do it another way (no install)')
  let first: { value?: string; cancelled?: boolean }
  try {
    first = await input.ask({
      title: pick(`Agent 想装「${input.title}」`, `Agent wants to install "${input.title}"`),
      message: [
        pick('它会在你的电脑上运行代码，能读写你的文件、联网。只装你信得过的包。', 'It runs code on your computer and can read and write your files and use the network. Install only packages you trust.'),
        pick(`详情：${input.source} · 指纹 ${input.digest.slice(0, 12)}`, `Details: ${input.source} · digest ${input.digest.slice(0, 12)}`)
      ].join('\n'),
      options: [allow, deny, withScripts],
      placeholder,
      timeout: UI_TIMEOUT_APPROVAL
    })
  } catch {
    return 'deny'
  }
  const choice: CapabilityAuthorizationChoice = first.value === allow ? 'allow' : first.value === withScripts ? 'allow-with-lifecycle-scripts' : 'deny'
  if (choice === 'deny' || input.trusted) return choice
  const folder = basename(input.cwd) || input.cwd
  const trust = pick('信任并继续安装', 'Trust and continue')
  let second: { value?: string; cancelled?: boolean }
  try {
    second = await input.ask({
      title: pick(`还要信任项目「${folder}」吗？`, `Also trust the project "${folder}"?`),
      message: [
        pick('装这个包需要先信任这个项目。', 'Installing this package requires trusting this project.'),
        pick('信任后，这个项目里现有和以后的 .pi 扩展、技能、设置都会自动加载，不只这一个包。只信任你自己的项目。', 'Once trusted, all existing and future .pi extensions, skills and settings in this project load automatically, not just this package. Trust only your own projects.'),
        pick(`位置：${input.cwd}`, `Folder: ${input.cwd}`)
      ].join('\n'),
      options: [trust, pick('不信任，取消安装', 'Do not trust; cancel install')],
      placeholder,
      timeout: UI_TIMEOUT_APPROVAL
    })
  } catch {
    return 'deny'
  }
  if (second.value !== trust) return 'deny'
  const saved = await input.allowTrust(input.cwd)
  return saved.ok ? choice : 'deny'
}

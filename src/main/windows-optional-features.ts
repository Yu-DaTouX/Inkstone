import { shell } from 'electron'

// OpenSSH 一键安装不成时，直接打开 Windows「设置 → 系统 → 可选功能」让人手动添加，不再让人照着文字找路径
export async function openWindowsOptionalFeatures(): Promise<{ ok: boolean }> {
  if (process.platform !== 'win32') return { ok: false }
  try {
    await shell.openExternal('ms-settings:optionalfeatures')
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

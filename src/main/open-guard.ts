import { basename } from 'node:path'

function isUnsafeNameChar(code: number): boolean {
  return code < 0x20 || code === 0x7f || code === 0x200e || code === 0x200f || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
}

function hasUnsafeNameChar(name: string): boolean {
  for (let i = 0; i < name.length; i += 1) if (isUnsafeNameChar(name.charCodeAt(i))) return true
  return false
}

export type OpenBlockReason = 'unsafe-name' | 'alternate-stream'

export function openBlockReason(target: string): OpenBlockReason | null {
  const trimmed = String(target ?? '').trim()
  if (!trimmed || /[\\/]$/.test(trimmed)) return null
  const name = basename(trimmed.replace(/\\/g, '/'))
  if (hasUnsafeNameChar(name)) return 'unsafe-name'
  if (name.includes(':')) return 'alternate-stream'
  return null
}

export function openBlockedByName(target: string): boolean {
  return openBlockReason(target) !== null
}

// 系统用默认方式“打开”就会直接运行的类型：程序、安装包、脚本、快捷方式等
const EXECUTABLE_EXTENSIONS = new Set([
  'exe', 'com', 'scr', 'pif', 'cpl', 'msc', 'msi', 'msp', 'msix', 'msixbundle', 'appx', 'appxbundle', 'appinstaller', 'application', 'appref-ms', 'gadget',
  'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'ps1xml', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'wsc', 'hta', 'sct', 'reg', 'inf', 'scf', 'lnk', 'url', 'settingcontent-ms', 'diagcab',
  'jar', 'py', 'pyw', 'pyz', 'pl', 'rb',
  'sh', 'bash', 'zsh', 'csh', 'ksh', 'command', 'tool', 'app', 'pkg', 'mpkg', 'dmg', 'workflow', 'scpt', 'scptd', 'applescript', 'terminal',
  'desktop', 'appimage', 'run', 'bin', 'deb', 'rpm', 'flatpakref', 'snap',
  // 帮助文件能跑脚本；磁盘镜像打开即挂载，里面的程序不带下载标记；网址快捷方式和 Excel 加载项同理
  'chm', 'hlp', 'iso', 'img', 'vhd', 'vhdx', 'xll', 'library-ms', 'searchconnector-ms', 'website', 'webloc', 'fileloc', 'inetloc'
])

export type ExecutableOpenKind = 'extension' | 'exec-bit'

export function openExtension(target: string): string {
  const trimmed = String(target ?? '').trim().replace(/[\\/]+$/, '')
  // Windows 会忽略文件名末尾的点和空格，“a.exe.”照样当 .exe 运行
  const name = basename(trimmed.replace(/\\/g, '/')).replace(/[. ]+$/, '')
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function executableOpenKind(target: string, info: { directory: boolean; mode?: number; platform?: string }): ExecutableOpenKind | null {
  const ext = openExtension(target)
  if (info.directory) return ext === 'app' ? 'extension' : null
  if (EXECUTABLE_EXTENSIONS.has(ext)) return 'extension'
  if ((info.platform ?? process.platform) !== 'win32' && typeof info.mode === 'number' && (info.mode & 0o111) !== 0) return 'exec-bit'
  return null
}

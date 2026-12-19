import { pick } from '../../../shared/ui-lang'

export type ConnCause = 'git' | 'port' | 'blocked' | 'unknown'

// 后台启动失败时的原文多是 stderr 或退出码；先认出几种重试也不会好的原因
export function connCause(detail: string): ConnCause {
  const text = detail || ''
  if (/\bgit\b[^\n]*(not found|ENOENT|not recognized|找不到|未找到)|(ENOENT|找不到)[^\n]*\bgit(\.exe)?\b|requires? git|需要 ?Git/i.test(text)) return 'git'
  if (/EADDRINUSE|address already in use|端口.*(占用|被用)/i.test(text)) return 'port'
  if (/EPERM|EACCES|EBUSY|operation not permitted|access is denied|拒绝访问|quarantin|virus|病毒|被拦截|ENOENT[^\n]*(pi-runtime|node\.exe|\.node\b|dist[\\/]bundle)/i.test(text)) return 'blocked'
  return 'unknown'
}

export function connCauseText(cause: ConnCause): string {
  if (cause === 'git') return pick('电脑上没有可用的 Git，砚的后台要用它。装好 Git 后再重试。', 'Git is not available on this computer, and the background service needs it. Install Git, then retry.')
  if (cause === 'port') return pick('需要的端口被别的程序占着。关掉占用的程序或重启电脑后再重试。', 'A port it needs is in use by another program. Close that program or restart, then retry.')
  if (cause === 'blocked') return pick('砚的文件可能被杀毒软件拦截或隔离了。把砚加进信任列表后再重试。', 'Antivirus software may have blocked or quarantined Inkstone files. Allow Inkstone, then retry.')
  return pick('常见原因：杀毒软件拦截、缺少 Git、端口被占用。', 'Common causes: antivirus blocking, missing Git, or a port in use.')
}

export function connDiagnostics(input: { version: string; build: string; conn: string; detail: string; logs: readonly string[] }): string {
  return [
    `Inkstone ${input.version}${input.build ? ` (${input.build})` : ''}`,
    `platform: ${navigator.platform}`,
    `conn: ${input.conn}`,
    `detail: ${input.detail || '-'}`,
    '',
    ...input.logs.slice(-30)
  ].join('\n')
}

type ComposerMode = 'bash' | 'cmd' | null

export interface ShellInput {
  command: string
  excludeFromContext: boolean
}

// 恰好两个 ! 是隐私边界，不是执行许可。前导空白不授权执行，但也不能在 trim 后把 !! 发出去。
export function hasPrivateShellPrefix(value: string): boolean {
  const text = value.trimStart()
  return text.startsWith('!!') && !text.startsWith('!!!')
}

function hasAsciiCommandHead(command: string): boolean {
  return /^[A-Za-z0-9_.~/\\$"'(][\x21-\x7e]*(?:\s|$)/.test(command)
}

function explicitShellSyntax(command: string): boolean {
  // 只放宽有明确路径前缀的程序和完整的 Bash 命令组，不把任意中文或粘贴的 JSON 当命令。
  if (/^["']?(?:\.{1,2}[/\\]|~\/|\/|[A-Za-z]:[/\\]|\\\\)/.test(command)) return true
  return /^\{\s/.test(command) && /;\s*\}$/.test(command) && hasAsciiCommandHead(command.slice(1).trimStart())
}

export function shellInputOf(value: string): ShellInput | null {
  if (!value.startsWith('!')) return null
  const excludeFromContext = value.startsWith('!!')
  const command = value.slice(excludeFromContext ? 2 : 1).trim()
  if (!hasAsciiCommandHead(command) && !(excludeFromContext && explicitShellSyntax(command))) return null
  return { command, excludeFromContext }
}

export function composerMode(value: string): ComposerMode {
  if (shellInputOf(value)) return 'bash'
  if (value.startsWith('/')) return 'cmd'
  return null
}

export function composerLocalCommand(value: string, commands: readonly { source: string; name: string }[]): boolean {
  if (hasPrivateShellPrefix(value) || shellInputOf(value)) return true
  if (value === '/login' || value.startsWith('/login ')) return true
  const name = /^\/([^\s]+)/.exec(value)?.[1]?.toLowerCase()
  if (!name) return false
  if (name === 'ultracode') return value.trim().toLowerCase() === '/ultracode'
  return commands.some(
    (command) => (command.source === 'yan' || command.source === 'compatibility') && command.name.toLowerCase() === name
  )
}

export type SlashGroup = 'common' | 'skill' | 'prompt' | 'extension' | 'advanced'

const COMMON_SLASH = new Set(['new', 'model', 'compact', 'btw', 'thinking', 'browser', 'copy', 'export', 'name', 'settings'])
const SLASH_GROUP_RANK: Record<SlashGroup, number> = { common: 0, skill: 1, prompt: 2, extension: 3, advanced: 4 }

export function slashGroupOf(command: { source: string; name: string }): SlashGroup {
  if (command.source === 'skill' || command.source === 'prompt' || command.source === 'extension') return command.source
  return command.source === 'yan' && COMMON_SLASH.has(command.name.toLowerCase()) ? 'common' : 'advanced'
}

export function slashGroupRank(command: { source: string; name: string }): number {
  return SLASH_GROUP_RANK[slashGroupOf(command)]
}

interface ComposerPlaceholderState {
  bash: boolean
  session: boolean
  firstRun: boolean
}

type ComposerPlaceholderKey =
  | 'composer.phBash'
  | 'composer.phSession'
  | 'composer.phFirst'
  | 'composer.phDraft'

export function composerPlaceholderKey(state: ComposerPlaceholderState): ComposerPlaceholderKey {
  if (state.bash) return 'composer.phBash'
  if (state.session) return 'composer.phSession'
  return state.firstRun ? 'composer.phFirst' : 'composer.phDraft'
}

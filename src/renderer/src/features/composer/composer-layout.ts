type ComposerMode = 'bash' | 'cmd' | null

export interface ShellInput {
  command: string
  excludeFromContext: boolean
}

// 「!!!急：…」「!好的」这类是要发给模型的话，只有「!」后紧跟一个 ASCII 命令词时才直接执行
export function shellInputOf(value: string): ShellInput | null {
  if (!value.startsWith('!')) return null
  const excludeFromContext = value.startsWith('!!')
  const rest = value.slice(excludeFromContext ? 2 : 1)
  if (!/^\s*[A-Za-z0-9_.~/\\$"'(]/.test(rest)) return null
  const head = rest.trimStart().split(/\s/, 1)[0] ?? ''
  if (!/^[\x21-\x7e]+$/.test(head)) return null
  return { command: rest.trim(), excludeFromContext }
}

export function composerMode(value: string): ComposerMode {
  if (shellInputOf(value)) return 'bash'
  if (value.startsWith('/')) return 'cmd'
  return null
}

export function composerLocalCommand(value: string, commands: readonly { source: string; name: string }[]): boolean {
  if (shellInputOf(value)) return true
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

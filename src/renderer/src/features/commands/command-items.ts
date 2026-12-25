import { shellInputOf } from '../composer/composer-layout'

export type CommandGroupId = 'common' | 'recent' | 'action' | 'session' | 'message' | 'globalMessage' | 'file' | 'content' | 'shell' | 'help'

export const COMMAND_GROUP_ORDER: readonly CommandGroupId[] = ['action', 'session']

export const PALETTE_GROUP_ORDER: readonly CommandGroupId[] = ['common', 'recent', 'action', 'session', 'message', 'globalMessage', 'file', 'content', 'shell', 'help']

export const COMMAND_ACTION_IDS = {
  newSession: 'newSession',
  focusSearch: 'focusSearch',
  toggleSidebar: 'toggleSidebar',
  toggleWorkspace: 'toggleWorkspace',
  toggleTheme: 'toggleTheme',
  openSettings: 'openSettings',
  openSideBySide: 'openSideBySide',
  stopSession: 'stopSession',
  switchModel: 'switchModel',
  permissionDanger: 'permissionMode:danger',
  permissionAll: 'permissionMode:all',
  permissionOpen: 'permissionMode:open',
  compactSession: 'compactSession',
  workspaceChanges: 'workspaceChanges',
  workspaceTerminal: 'workspaceTerminal',
  workspaceFiles: 'workspaceFiles',
  workspaceBrowser: 'workspaceBrowser',
  workspacePreview: 'workspacePreview',
  settingsUsage: 'settingsUsage',
  shareSession: 'shareSession',
  joinWatch: 'joinWatch',
  capturePrivacyWindow: 'capturePrivacyWindow',
  setSessionGoal: 'setSessionGoal'
} as const

// 和输入框同义：@ 文件、/ 命令、! Shell；输入框没有的 % # ? 才是面板独有
export type CommandPrefix = '/' | '@' | '%' | '#' | '!' | '?'

export const COMMAND_PREFIXES: readonly CommandPrefix[] = ['/', '@', '%', '#', '!', '?']

/** 面板底部常驻的前缀提示，其余在 ? 里 */
export const PALETTE_TIP_PREFIXES: readonly CommandPrefix[] = ['@', '/', '#', '!']

export type PaletteMode = 'default' | 'action' | 'message' | 'file' | 'content' | 'shell' | 'help'

export interface ParsedPaletteQuery {
  mode: PaletteMode
  term: string
}

// > 是旧版和 VS Code 的「只看命令」，留作 / 的别名；旧版 @ 切换会话改为不带前缀直接搜
const PREFIX_ALIASES: Readonly<Record<string, CommandPrefix>> = {
  '>': '/',
  '》': '/',
  '＞': '/',
  '＠': '@',
  '＃': '#',
  '／': '/',
  '％': '%',
  '！': '!',
  '？': '?'
}

const PREFIX_MODES: Readonly<Record<CommandPrefix, PaletteMode>> = {
  '/': 'action',
  '@': 'file',
  '%': 'content',
  '#': 'message',
  '!': 'shell',
  '?': 'help'
}

export function parsePaletteQuery(query: string): ParsedPaletteQuery {
  const first = query.slice(0, 1)
  const head = PREFIX_ALIASES[first] ?? first
  const mode = PREFIX_MODES[head as CommandPrefix]
  if (!mode) return { mode: 'default', term: query }
  return { mode, term: query.slice(1).replace(/^\s+/, '') }
}

export function prefixMode(prefix: CommandPrefix): PaletteMode {
  return PREFIX_MODES[prefix]
}

/** ! 后的命令按输入框同一规则判断：!! 不进上下文，像中文句子的不当命令 */
export function paletteShellItem(term: string): CommandItem | null {
  const shell = shellInputOf(`!${term.replace(/^！/, '!')}`)
  if (!shell?.command) return null
  return {
    id: 'shell',
    group: 'shell',
    label: shell.command,
    keywords: '',
    shellCommand: shell.command,
    shellExcludeFromContext: shell.excludeFromContext || undefined
  }
}

export interface CommandItem {
  id: string
  group: CommandGroupId
  label: string
  description?: string
  matchQuery?: string
  keywords: string
  shortcut?: readonly string[]
  disabled?: boolean
  reason?: string
  sessionPath?: string
  messageId?: string
  /** 空串表示「不带前缀」那一行 */
  helpPrefix?: CommandPrefix | ''
  shellCommand?: string
  shellExcludeFromContext?: boolean
  meta?: string
  filePath?: string
  line?: number
  column?: number
}

export function commandTokens(query: string): string[] {
  return [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 6)
}

export function commandMatchScore(item: CommandItem, tokens: readonly string[]): number | null {
  if (!tokens.length) return 0
  const label = item.label.toLowerCase()
  if (!tokens.every((token) => label.includes(token) || item.keywords.includes(token))) return null
  if (label.startsWith(tokens[0])) return 0
  if (label.includes(tokens[0])) return 1
  return 2
}

export function rankCommands(items: readonly CommandItem[], query: string): CommandItem[] {
  const tokens = commandTokens(query)
  const ranked: { item: CommandItem; score: number; order: number }[] = []
  items.forEach((item, order) => {
    const score = commandMatchScore(item, tokens)
    if (score === null) return
    ranked.push({ item, score, order })
  })
  ranked.sort((a, b) => a.score - b.score || a.order - b.order)
  return ranked.map((entry) => entry.item)
}

export interface CommandGroup {
  group: CommandGroupId
  items: CommandItem[]
}

export function groupCommands(
  items: readonly CommandItem[],
  order: readonly CommandGroupId[] = COMMAND_GROUP_ORDER
): CommandGroup[] {
  return order
    .map((group) => ({ group, items: items.filter((item) => item.group === group) }))
    .filter((section) => section.items.length > 0)
}

export function limitCommands(items: readonly CommandItem[], sessionLimit: number): CommandItem[] {
  return limitCommandGroup(items, 'session', sessionLimit)
}

export function limitCommandGroup(
  items: readonly CommandItem[],
  group: CommandGroupId,
  limit: number
): CommandItem[] {
  if (limit < 0) return [...items]
  let seen = 0
  return items.filter((item) => {
    if (item.group !== group) return true
    if (seen >= limit) return false
    seen += 1
    return true
  })
}

const COMMON_ACTION_ORDER: readonly string[] = [
  COMMAND_ACTION_IDS.stopSession,
  COMMAND_ACTION_IDS.newSession,
  COMMAND_ACTION_IDS.switchModel,
  COMMAND_ACTION_IDS.permissionDanger,
  COMMAND_ACTION_IDS.permissionAll,
  COMMAND_ACTION_IDS.compactSession,
  COMMAND_ACTION_IDS.openSettings
]

export function commonCommands(actions: readonly CommandItem[]): CommandItem[] {
  return COMMON_ACTION_ORDER.flatMap((id) => {
    const found = actions.find((item) => item.id === id)
    return found ? [{ ...found, group: 'common' as const }] : []
  })
}

/** 空查询时在常用操作下面给几条最近会话，不用记前缀也能切换 */
export function recentSessionCommands(sessions: readonly CommandItem[], currentPath: string | null, limit = 3): CommandItem[] {
  return sessions
    .filter((item) => item.sessionPath && item.sessionPath !== currentPath)
    .slice(0, limit)
    .map((item) => ({ ...item, id: `recent:${item.sessionPath}`, group: 'recent' as const }))
}

export function messageSnippet(text: string, max = 72): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  return `${flat.slice(0, Math.max(1, max - 1))}…`
}

export function navigableCommands(items: readonly CommandItem[]): CommandItem[] {
  return items.filter((item) => !item.disabled)
}

export function shouldExecuteOnEnter(event: {
  key: string
  isComposing?: boolean
  keyCode?: number
}): boolean {
  if (event.key !== 'Enter') return false
  if (event.isComposing) return false
  if (event.keyCode === 229) return false
  return true
}

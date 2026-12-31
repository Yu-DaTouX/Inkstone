import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import {
  CircleHelp,
  Bot,
  Camera,
  ChevronsDownUp,
  Columns2,
  Eye,
  FileDiff,
  FileText,
  Folder,
  Globe,
  MessageSquare,
  MessageSquareText,
  Moon,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  SlidersHorizontal,
  Square,
  SquarePen,
  SquareTerminal,
  Sun,
  TextSearch,
  UserRound,
  Users,
  X,
  type LucideIcon
} from '../../ui/icons'
import { useSessionWatch } from '../../state/session-watch'
import { usePrivacyCapture } from '../window/privacy-capture-store'
import { useGoalBanner } from '../session/goal-banner-store'
import { watchText } from '../watch/watch-text'
import { useI18n } from '../../i18n'
import type { SessionSummary, UIMessage } from '../../../../shared/ipc'
import { useStore } from '../../state/store'
import { useUiV3 } from '../../state/ui-v3'
import { displayedSessionOf, useSplitView } from '../../state/split-view'
import { sideBySideCandidate } from '../../app/SideBySideLayout'
import { openSettingsDialog } from '../settings/root/deep-link'
import { sessionViewIdentity, viewMatchesProjectedSession } from '../session/view-state'
import { currentPanelEntry, toolSurface, useRightPanel } from '../../state/right-panel'
import { activateWorkspaceOwner, captureActivationTarget } from '../workbench/activation'
import { WORKBENCH_ACTIVE_TABS, type WorkbenchTabId } from '../workbench/types'
import { leaveTurnChanges } from '../changes/turn-view'
import { showPreview } from '../workbench/preview-bindings'
import { toAbsolutePath } from '../files/files-model'
import { usePaletteFileOwner, usePaletteFileSearch, type PaletteFileSearch } from './use-palette-file-search'
import { usePaletteSessionSearch, type PaletteSessionSearch } from './use-palette-session-search'
import {
  buildCurrentSessionMessageItems,
  buildGlobalSessionMessageItems,
  CURRENT_MESSAGE_LIMIT,
  findMatchingMessageId,
  GLOBAL_MESSAGE_LIMIT_DEFAULT,
  GLOBAL_MESSAGE_LIMIT_MODE
} from './command-message-search'
import { splitSnippet } from '../sidebar/content-search'
import {
  CommandSurface,
  CommandSurfaceBody,
  CommandSurfaceFooter,
  CommandSurfaceHeader,
  EmptyState,
  IconButton,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Kbd,
  KbdGroup,
  ListRow,
  Notice,
  Spinner,
  usePresence
} from '../../ui'
import { SHORTCUTS, type ShortcutId } from '../../app/shortcuts'
import {
  COMMAND_ACTION_IDS,
  COMMAND_PREFIXES,
  PALETTE_GROUP_ORDER,
  PALETTE_TIP_PREFIXES,
  commonCommands,
  groupCommands,
  limitCommandGroup,
  limitCommands,
  navigableCommands,
  paletteShellItem,
  parsePaletteQuery,
  prefixMode,
  rankCommands,
  recentSessionCommands,
  shouldExecuteOnEnter,
  type CommandItem,
  type CommandPrefix,
  type PaletteMode
} from './command-items'
import { commandText } from './command-text'
import { settingsText } from '../settings/settings-text'
import { settingsNavEntries } from '../settings/types'
import { settingsNavLabel } from '../settings/root/nav-label'
import './command-palette.css'
import { shortProject as shortPath } from '../sidebar/sidebar-model'
import { normalizePermissionMode } from '../../../../shared/approval'
import { requestPermissionMode } from '../permission-confirm'
import { runtimeModeIcons } from '../../t3/components/chat/runtimeModeConfig'

const SESSION_LIMIT = 8

const WORKSPACE_ACTION_TABS: Record<string, WorkbenchTabId> = {
  [COMMAND_ACTION_IDS.workspaceChanges]: 'changes',
  [COMMAND_ACTION_IDS.workspaceTerminal]: 'terminal',
  [COMMAND_ACTION_IDS.workspaceFiles]: 'files',
  [COMMAND_ACTION_IDS.workspaceBrowser]: 'browser',
  [COMMAND_ACTION_IDS.workspacePreview]: 'files'
}

export interface CommandPaletteProps {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  onNavigate?: (route: 'chat') => void
}

interface RunResult {
  ok: boolean
  error?: string
  keepOpen?: boolean
  /** 面板退场完成、焦点归还之后再做的事 */
  afterClose?: () => void
}

const SETTINGS_COMMAND_PREFIX = 'settings:'
const SETTINGS_NAV = settingsNavEntries()

const ACTION_ICONS: Record<string, LucideIcon> = {
  [COMMAND_ACTION_IDS.newSession]: SquarePen,
  [COMMAND_ACTION_IDS.focusSearch]: Search,
  [COMMAND_ACTION_IDS.toggleSidebar]: PanelLeft,
  [COMMAND_ACTION_IDS.toggleWorkspace]: PanelRight,
  [COMMAND_ACTION_IDS.openSettings]: Settings,
  [COMMAND_ACTION_IDS.openSideBySide]: Columns2,
  [COMMAND_ACTION_IDS.workspaceChanges]: FileDiff,
  [COMMAND_ACTION_IDS.workspaceTerminal]: SquareTerminal,
  [COMMAND_ACTION_IDS.workspaceFiles]: Folder,
  [COMMAND_ACTION_IDS.workspaceBrowser]: Globe,
  [COMMAND_ACTION_IDS.workspacePreview]: Eye,
  [COMMAND_ACTION_IDS.settingsUsage]: UserRound,
  [COMMAND_ACTION_IDS.stopSession]: Square,
  [COMMAND_ACTION_IDS.shareSession]: Users,
  [COMMAND_ACTION_IDS.joinWatch]: Users,
  [COMMAND_ACTION_IDS.capturePrivacyWindow]: Camera,
  [COMMAND_ACTION_IDS.setSessionGoal]: Bot,
  [COMMAND_ACTION_IDS.switchModel]: Bot,
  [COMMAND_ACTION_IDS.compactSession]: ChevronsDownUp
}

const PERMISSION_COMMANDS = [
  { mode: 'danger', id: COMMAND_ACTION_IDS.permissionDanger, text: 'permissionToDanger' },
  { mode: 'all', id: COMMAND_ACTION_IDS.permissionAll, text: 'permissionToAll' },
  { mode: 'open', id: COMMAND_ACTION_IDS.permissionOpen, text: 'permissionToOpen' }
] as const

function commandIcon(item: CommandItem, theme: string): LucideIcon {
  if (item.group === 'session' || item.group === 'recent') return MessageSquare
  if (item.group === 'shell') return SquareTerminal
  if (item.group === 'message' || item.group === 'globalMessage') return MessageSquareText
  if (item.group === 'help') return CircleHelp
  if (item.group === 'file') return FileText
  if (item.group === 'content') return TextSearch
  if (item.id === COMMAND_ACTION_IDS.toggleTheme) return theme === 'dark' ? Sun : Moon
  const permission = PERMISSION_COMMANDS.find((entry) => entry.id === item.id)
  if (permission) return runtimeModeIcons[permission.mode]
  if (item.id.startsWith(SETTINGS_COMMAND_PREFIX)) return SlidersHorizontal
  return ACTION_ICONS[item.id] ?? SquarePen
}

function shortcutKeys(id: ShortcutId): readonly string[] | undefined {
  return SHORTCUTS.find((def) => def.id === id)?.keys
}

export function CommandPalette(props: CommandPaletteProps): ReactElement | null {
  const presence = usePresence(props.isOpen, { exit: '3' })
  const afterClose = useRef<(() => void) | null>(null)
  useEffect(() => {
    // 重新打开就作废；真正卸载（焦点已归还）后才执行
    if (props.isOpen) afterClose.current = null
    if (presence.present) return
    const run = afterClose.current
    afterClose.current = null
    run?.()
  }, [presence.present, props.isOpen])
  const onAfterClose = useCallback((run: () => void) => { afterClose.current = run }, [])
  return presence.present ? <CommandPaletteBody {...props} onAfterClose={onAfterClose} /> : null
}

const NO_MESSAGES: readonly UIMessage[] = []
const NO_SESSIONS: readonly SessionSummary[] = []
const NO_TITLES: Readonly<Record<string, string>> = {}

function CommandPaletteBody({ isOpen, onOpenChange, onNavigate, onAfterClose }: CommandPaletteProps & { onAfterClose: (run: () => void) => void }): ReactElement | null {
  const { lang } = useI18n()
  const text = commandText(lang)
  const settingsCopy = settingsText(lang)

  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  // 每次打开、关闭、卸载都换代；异步命令返回时代号不符就只丢弃结果，不动新一代的 busy、错误和开关
  const generation = useRef(0)
  useEffect(() => () => { generation.current += 1 }, [])
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const parsed = useMemo(() => parsePaletteQuery(query), [query])
  const trimmedTerm = parsed.term.trim()
  const searchSessions = parsed.mode === 'default'
  const needSessions = parsed.mode === 'default' || parsed.mode === 'message'
  const searchArchived = searchSessions && !!trimmedTerm
  const searchMessages = isOpen && parsed.mode === 'message' && !!trimmedTerm
  const searchActions = parsed.mode === 'default' || parsed.mode === 'action'
  const theme = useStore((s) => s.settings?.theme ?? 'dark')
  const permission = useStore((s) => normalizePermissionMode(s.settings?.permissionMode))
  const hasSession = useStore((s) => !!s.session?.sessionId)
  const viewPath = useStore((s) => needSessions ? (s.peekedPath ?? s.session?.sessionFile ?? null) : null)
  const canRunShell = useStore((s) => !!(s.session?.sessionId || s.peekedPath))
  const sessions = useStore((s) => needSessions ? s.sessions : NO_SESSIONS)
  const titles = useStore((s) => needSessions ? s.titles : NO_TITLES)
  const manualTitles = useStore((s) => needSessions ? s.manualTitles : NO_TITLES)
  const messages = useStore((s) => searchMessages ? s.messages : NO_MESSAGES)
  const running = useStore((s) => {
    if (!searchActions || !(s.session?.isAgentRunning || s.session?.isStreaming)) return false
    return viewMatchesProjectedSession(sessionViewIdentity(s), s.session)
  })

  useEffect(() => {
    generation.current += 1
    if (!isOpen) return
    setQuery('')
    setActiveIndex(0)
    setError(null)
    setBusy(false)
    busyRef.current = false
    const id = window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => window.clearTimeout(id)
  }, [isOpen])

  const actionItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [
      {
        id: COMMAND_ACTION_IDS.newSession,
        group: 'action',
        label: text.newSession,
        keywords: 'new chat session 新建 新对话 新会话',
        shortcut: shortcutKeys('newSession')
      },
      {
        id: COMMAND_ACTION_IDS.switchModel,
        group: 'action',
        label: text.switchModel,
        keywords: 'model switch provider 模型 切换 换模型'
      },
      ...PERMISSION_COMMANDS.filter((entry) => entry.mode !== permission).map((entry): CommandItem => ({
        id: entry.id,
        group: 'action',
        label: text[entry.text],
        keywords: 'permission approve unrestricted mode 权限 审批 危险 直接执行 放开 档位'
      })),
      {
        id: COMMAND_ACTION_IDS.focusSearch,
        group: 'action',
        label: text.focusSearch,
        keywords: 'search sidebar find chat 搜索 侧栏 会话'
      },
      {
        id: COMMAND_ACTION_IDS.toggleSidebar,
        group: 'action',
        label: text.toggleSidebar,
        keywords: 'sidebar rail panel 侧栏 左栏 收起 展开',
        shortcut: shortcutKeys('toggleSidebar')
      },
      {
        id: COMMAND_ACTION_IDS.toggleWorkspace,
        group: 'action',
        label: text.toggleWorkspace,
        keywords: 'workspace panel right 工作区 右栏 面板 收起 展开',
        shortcut: shortcutKeys('toggleWorkspace')
      },
      {
        id: COMMAND_ACTION_IDS.toggleTheme,
        group: 'action',
        label: theme === 'dark' ? text.themeToLight : text.themeToDark,
        keywords: 'theme dark light appearance 主题 深色 浅色 外观'
      },
      {
        id: COMMAND_ACTION_IDS.openSettings,
        group: 'action',
        label: text.openSettings,
        keywords: 'settings preferences options 设置 首选项',
        shortcut: shortcutKeys('openSettings')
      },
      {
        id: COMMAND_ACTION_IDS.openSideBySide,
        group: 'action',
        label: text.openSideBySide,
        keywords: 'split side by side panes 并排 分屏 双栏',
        shortcut: shortcutKeys('splitNewRight')
      },
      {
        id: COMMAND_ACTION_IDS.workspaceChanges,
        group: 'action',
        label: text.workspaceChanges,
        keywords: 'workspace changes diff 工作区 改动 差异',
        shortcut: shortcutKeys('workspaceTab1')
      },
      {
        id: COMMAND_ACTION_IDS.workspaceTerminal,
        group: 'action',
        label: text.workspaceTerminal,
        keywords: 'workspace terminal shell 工作区 终端',
        shortcut: shortcutKeys('openTerminal')
      },
      {
        id: COMMAND_ACTION_IDS.workspaceFiles,
        group: 'action',
        label: text.workspaceFiles,
        keywords: 'workspace files tree 工作区 文件',
        shortcut: shortcutKeys('workspaceTab3')
      },
      {
        id: COMMAND_ACTION_IDS.workspaceBrowser,
        group: 'action',
        label: text.workspaceBrowser,
        keywords: 'workspace browser web 工作区 浏览器',
        shortcut: shortcutKeys('workspaceTab4')
      },
      {
        id: COMMAND_ACTION_IDS.workspacePreview,
        group: 'action',
        label: text.workspacePreview,
        keywords: 'workspace preview html 工作区 预览',
        shortcut: shortcutKeys('workspaceTab5')
      },
      ...SETTINGS_NAV.map((entry): CommandItem => {
        const name = settingsNavLabel(entry, settingsCopy)
        return {
          id: `${SETTINGS_COMMAND_PREFIX}${entry.key}`,
          group: 'action',
          label: `${text.settingsPrefix} · ${name}`,
          keywords: `settings 设置 ${entry.key.replace('-', ' ')} ${name}`
        }
      }),
      {
        id: COMMAND_ACTION_IDS.settingsUsage,
        group: 'action',
        label: text.settingsUsage,
        keywords: 'profile usage tokens cost 个人主页 主页 用量 费用'
      },
      {
        id: COMMAND_ACTION_IDS.shareSession,
        group: 'action',
        label: watchText(lang).paletteShare,
        keywords: 'share watch viewer invite 共享 旁观 邀请 多人'
      },
      {
        id: COMMAND_ACTION_IDS.joinWatch,
        group: 'action',
        label: watchText(lang).paletteJoin,
        keywords: 'join watch viewer invite 加入 旁观 共享 邀请 多人'
      },
      {
        id: COMMAND_ACTION_IDS.capturePrivacyWindow,
        group: 'action',
        label: lang === 'en-US' ? 'Capture Window (Privacy Redact)' : '隐私打码截图窗口',
        keywords: 'capture screenshot privacy redact blur sidebar 截图 隐私 打码 侧边栏 分享'
      },
      {
        id: COMMAND_ACTION_IDS.setSessionGoal,
        group: 'action',
        label: lang === 'en-US' ? 'Set Session Goal' : '设置会话目标',
        keywords: 'goal 目标 预埋'
      }
    ]
    if (hasSession && !running) {
      items.push({
        id: COMMAND_ACTION_IDS.compactSession,
        group: 'action',
        label: text.compactSession,
        keywords: 'compact context summarize 压缩 上下文 整理 概括'
      })
    }
    if (running) {
      items.push({
        id: COMMAND_ACTION_IDS.stopSession,
        group: 'action',
        label: text.stopSession,
        keywords: 'stop abort cancel interrupt 停止 中断 取消',
        shortcut: shortcutKeys('stopRun')
      })
    }
    return items
  }, [text, settingsCopy, theme, running, lang, permission, hasSession])

  const sessionItemsOf = useCallback(
    (archived: boolean): CommandItem[] =>
      sessions
        .filter((item) => !item.archivedAt !== archived)
        .sort((a, b) => (b.lastActivityAt ?? b.updatedAt) - (a.lastActivityAt ?? a.updatedAt))
        .map((item) => ({
          id: `session:${item.path}`,
          group: 'session' as const,
          label: manualTitles[item.id] ?? titles[item.id] ?? (item.title?.trim() || shortPath(item.path)),
          keywords: [item.cwd, item.path, item.projectId].filter(Boolean).join(' ').toLowerCase(),
          sessionPath: item.path,
          meta: item.cwd ? shortPath(item.cwd) : ''
        })),
    [sessions, titles, manualTitles]
  )
  const sessionItems = useMemo(() => sessionItemsOf(false), [sessionItemsOf])
  const archivedSessionItems = useMemo(() => searchArchived ? sessionItemsOf(true) : [], [searchArchived, sessionItemsOf])
  const owner = usePaletteFileOwner(parsed.mode)
  const fileSearch = usePaletteFileSearch(parsed.mode, trimmedTerm, owner)
  const sessionSearch = usePaletteSessionSearch(isOpen, parsed.mode, trimmedTerm)

  const messageItems = useMemo<CommandItem[]>(() => {
    if (!searchMessages) return []
    return limitCommandGroup(
      buildCurrentSessionMessageItems(messages, trimmedTerm, (role) => roleLabel(role, text), CURRENT_MESSAGE_LIMIT),
      'message',
      CURRENT_MESSAGE_LIMIT
    )
  }, [searchMessages, messages, trimmedTerm, text])

  const defaultRanked = useMemo<CommandItem[]>(() => {
    if (parsed.mode !== 'default' || !trimmedTerm) return []
    return limitCommands(
      [...rankCommands([...actionItems, ...sessionItems], parsed.term), ...rankCommands(archivedSessionItems, parsed.term)],
      SESSION_LIMIT
    )
  }, [parsed.mode, parsed.term, trimmedTerm, actionItems, sessionItems, archivedSessionItems])

  const globalMessageItems = useMemo<CommandItem[]>(() => {
    if (sessionSearch.hits.length === 0 || sessionSearch.query !== trimmedTerm) return []
    const isMessageMode = parsed.mode === 'message'
    const excludePaths = isMessageMode
      ? (messageItems.length > 0 && viewPath ? [viewPath] : [])
      : defaultRanked.flatMap((item) => (item.sessionPath ? [item.sessionPath] : []))
    return buildGlobalSessionMessageItems({
      hits: sessionSearch.hits,
      sessions,
      titles,
      manualTitles,
      query: trimmedTerm,
      excludePaths,
      limit: isMessageMode ? GLOBAL_MESSAGE_LIMIT_MODE : GLOBAL_MESSAGE_LIMIT_DEFAULT,
      archivedLabel: text.archivedBadge,
      matchesSuffix: text.messageMatchesSuffix,
      fallbackTitle: (updatedAt) => new Date(updatedAt).toLocaleString(lang)
    })
  }, [sessionSearch.hits, sessionSearch.query, trimmedTerm, parsed.mode, messageItems.length, viewPath, defaultRanked, sessions, titles, manualTitles, text.archivedBadge, text.messageMatchesSuffix, lang])

  const helpItems = useMemo<CommandItem[]>(
    () => [
      { id: 'help:none', group: 'help' as const, label: text.helpDefault, keywords: 'help prefix default', helpPrefix: '' as const },
      ...COMMAND_PREFIXES.map((prefix) => ({
        id: `help:${prefix}`,
        group: 'help' as const,
        label: text.helpRows[prefix],
        keywords: `help prefix ${prefix}`,
        helpPrefix: prefix,
        meta: prefix
      }))
    ],
    [text]
  )

  const shellItem = useMemo<CommandItem | null>(() => {
    if (parsed.mode !== 'shell') return null
    const item = paletteShellItem(parsed.term)
    if (!item) return null
    if (!canRunShell) return { ...item, disabled: true, reason: text.shellNoSession }
    return item.shellExcludeFromContext ? { ...item, meta: text.shellNoContext } : item
  }, [parsed.mode, parsed.term, canRunShell, text])

  const visible = useMemo(() => {
    switch (parsed.mode) {
      case 'action':
        return rankCommands(actionItems, parsed.term)
      case 'message':
        if (!trimmedTerm) return []
        return [...messageItems, ...globalMessageItems]
      case 'file':
      case 'content':
        return trimmedTerm ? fileSearch.items : []
      case 'shell':
        return shellItem ? [shellItem] : []
      case 'help':
        return rankCommands(helpItems, parsed.term)
      default: {
        if (!trimmedTerm) return [...commonCommands(actionItems), ...recentSessionCommands(sessionItems, viewPath)]
        return [...defaultRanked, ...globalMessageItems]
      }
    }
  }, [parsed.mode, parsed.term, trimmedTerm, actionItems, sessionItems, defaultRanked, messageItems, globalMessageItems, helpItems, fileSearch.items, shellItem, viewPath])

  const groups = useMemo(() => groupCommands(visible, PALETTE_GROUP_ORDER), [visible])
  const options = useMemo(() => navigableCommands(visible), [visible])
  const optionIndex = useMemo(() => new Map(options.map((item, index) => [item.id, index])), [options])

  useEffect(() => {
    setActiveIndex(0)
    setError(null)
  }, [query])

  useEffect(() => {
    if (!options.length) return
    if (activeIndex > options.length - 1) setActiveIndex(options.length - 1)
  }, [options.length, activeIndex])

  const safeIndex = options.length ? Math.min(Math.max(activeIndex, 0), options.length - 1) : -1

  useEffect(() => {
    if (safeIndex < 0) return
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [safeIndex, options.length])

  const move = (delta: number): void => {
    if (!options.length) return
    setActiveIndex((current) => {
      const base = Math.min(Math.max(current, 0), options.length - 1)
      return (base + delta + options.length) % options.length
    })
  }

  const openWorkspaceTab = async (tab: WorkbenchTabId): Promise<RunResult> => {
    onNavigate?.('chat')
    if (WORKBENCH_ACTIVE_TABS.has(tab)) {
      const target = captureActivationTarget()
      const ok = await activateWorkspaceOwner(target)
      if (!ok) return { ok: false, error: text.activationFailed }
    }
    if (tab === 'changes') leaveTurnChanges()
    useRightPanel.getState().open(toolSurface(tab))
    return { ok: true }
  }

  const toggleWorkspace = async (): Promise<RunResult> => {
    onNavigate?.('chat')
    const entry = currentPanelEntry()
    if (entry.open) {
      useRightPanel.getState().setOpen(false)
      return { ok: true }
    }
    const active = entry.surfaces.find((item) => item.id === entry.active)
    if (active && WORKBENCH_ACTIVE_TABS.has(active.kind)) {
      const target = captureActivationTarget()
      const ok = await activateWorkspaceOwner(target)
      if (!ok) return { ok: false, error: text.activationFailed }
    }
    useRightPanel.getState().setOpen(true)
    return { ok: true }
  }

  const runItem = async (item: CommandItem): Promise<RunResult> => {
    const store = useStore.getState()

    if (item.helpPrefix !== undefined) {
      setQuery(item.helpPrefix)
      return { ok: true, keepOpen: true }
    }

    if (item.shellCommand) {
      onNavigate?.('chat')
      const result = await store.runBash(item.shellCommand, item.shellExcludeFromContext ? { excludeFromContext: true } : undefined)
      return result.ok ? { ok: true } : { ok: false, error: result.error ?? text.failed }
    }

    if (item.filePath) {
      if (!owner?.cwd) return { ok: false, error: text.fileNoProject }
      onNavigate?.('chat')
      const abs = toAbsolutePath(owner.cwd, item.filePath)
      showPreview(owner.key, abs, item.line ? { preview: true, line: item.line } : { preview: true })
      return { ok: true }
    }

    const workspaceTab = WORKSPACE_ACTION_TABS[item.id]
    if (workspaceTab) return openWorkspaceTab(workspaceTab)

    if (item.id.startsWith(SETTINGS_COMMAND_PREFIX)) {
      openSettingsDialog(item.id.slice(SETTINGS_COMMAND_PREFIX.length))
      return { ok: true }
    }

    switch (item.id) {
      case COMMAND_ACTION_IDS.newSession: {
        onNavigate?.('chat')
        const result = await store.newSession({ scope: 'global' })
        return result.ok ? { ok: true } : { ok: false, error: result.error ?? text.failed }
      }
      case COMMAND_ACTION_IDS.focusSearch:
        // 同切换模型：等面板卸载、焦点归还之后再聚焦，否则会被归还的焦点抢走
        return { ok: true, afterClose: () => window.dispatchEvent(new CustomEvent('yan-v3-focus-search')) }
      case COMMAND_ACTION_IDS.toggleSidebar:
        useUiV3.getState().toggleSidebar()
        return { ok: true }
      case COMMAND_ACTION_IDS.toggleWorkspace:
        return toggleWorkspace()
      case COMMAND_ACTION_IDS.toggleTheme: {
        const next = (store.settings?.theme ?? 'dark') === 'dark' ? 'light' : 'dark'
        await store.patchSettings({ theme: next, ...(store.settings?.themeFollowSystem ? { themeFollowSystem: false } : {}) })
        return { ok: true }
      }
      case COMMAND_ACTION_IDS.openSettings:
        openSettingsDialog()
        return { ok: true }
      case COMMAND_ACTION_IDS.openSideBySide: {
        onNavigate?.('chat')
        const state = useStore.getState()
        const current = displayedSessionOf({
          peekedSessionId: state.peekedSessionId,
          peekedPath: state.peekedPath,
          session: state.session ? { sessionId: state.session.sessionId, sessionFile: state.session.sessionFile } : null
        })
        if (!current) return { ok: false, error: text.failed }
        const taken = useSplitView.getState().split?.tiles ?? []
        const candidate = sideBySideCandidate(state.sessions, current, taken)
        if (!candidate) return { ok: false, error: text.sideBySideNoPeer }
        useSplitView.getState().open({ sessionId: candidate.id, path: candidate.path }, current)
        return { ok: true }
      }
      case COMMAND_ACTION_IDS.settingsUsage:
        useUiV3.getState().navigate({ name: 'usage' })
        return { ok: true }
      case COMMAND_ACTION_IDS.shareSession: {
        const state = useStore.getState()
        const sessionId = state.session?.sessionId
        if (!sessionId) return { ok: false, error: watchText(lang).noSession }
        const title = state.manualTitles[sessionId] || state.titles[sessionId] || state.session?.sessionName || sessionId
        useSessionWatch.getState().openShare(sessionId, title)
        return { ok: true }
      }
      case COMMAND_ACTION_IDS.joinWatch:
        useSessionWatch.getState().openJoin()
        return { ok: true }
      case COMMAND_ACTION_IDS.capturePrivacyWindow:
        return { ok: true, afterClose: () => usePrivacyCapture.getState().show() }
      case COMMAND_ACTION_IDS.setSessionGoal:
        onNavigate?.('chat')
        return { ok: true, afterClose: () => useGoalBanner.getState().openComposer() }
      case COMMAND_ACTION_IDS.stopSession:
        await store.abort()
        return { ok: true }
      case COMMAND_ACTION_IDS.switchModel: {
        onNavigate?.('chat')
        // 面板卸载、焦点归还之后再点输入框底栏的模型按钮，否则弹层会被面板关闭时的焦点归还收起
        return {
          ok: true,
          afterClose: () => {
            const trigger = document.querySelector<HTMLElement>('[data-testid="composer-v3"] [data-chat-provider-model-picker="true"]')
            if (trigger) trigger.click()
            else openSettingsDialog('models')
          }
        }
      }
      case COMMAND_ACTION_IDS.permissionDanger:
      case COMMAND_ACTION_IDS.permissionAll:
      case COMMAND_ACTION_IDS.permissionOpen: {
        const target = PERMISSION_COMMANDS.find((entry) => entry.id === item.id)
        if (target) requestPermissionMode(target.mode)
        return { ok: true }
      }
      case COMMAND_ACTION_IDS.compactSession: {
        onNavigate?.('chat')
        if (!(await store.ensureActivated())) return { ok: false, error: text.activationFailed }
        const result = await useStore.getState().compact()
        return result.ok ? { ok: true } : { ok: false, error: result.error ?? text.failed }
      }
      default: {
        if (item.messageId) {
          const messageId = item.messageId
          onNavigate?.('chat')
          if (await useStore.getState().locateMessage(messageId)) return { ok: true }
          return { ok: false, error: text.messageNotFound }
        }
        if (!item.sessionPath) return { ok: false, error: text.failed }
        const before = new Set(store.notices.map((notice) => notice.id))
        onNavigate?.('chat')
        // 预览别的会话时，底层活动会话并不在眼前
        const viewing = (state: typeof store): boolean => (state.peekedPath ?? state.session?.sessionFile) === item.sessionPath
        if (!viewing(store)) await store.switchSession(item.sessionPath)
        const after = useStore.getState()
        const addedError = after.notices.find((notice) => notice.type === 'error' && !before.has(notice.id))
        if (addedError) return { ok: false, error: addedError.text }
        if (viewing(after)) {
          const matchedId = item.matchQuery ? findMatchingMessageId(after.messages, item.matchQuery) : null
          return {
            ok: true,
            ...(matchedId ? { afterClose: () => { void useStore.getState().locateMessage(matchedId) } } : {})
          }
        }
        return { ok: false, error: text.switchFailed }
      }
    }
  }

  const execute = async (item: CommandItem): Promise<void> => {
    if (item.disabled || busyRef.current || !isOpen) return
    const run = generation.current
    busyRef.current = true
    setBusy(true)
    setError(null)
    let result: RunResult
    try {
      result = await runItem(item)
    } catch (caught) {
      result = { ok: false, error: caught instanceof Error ? caught.message : String(caught) }
    }
    if (run !== generation.current) return
    if (result.ok && !result.keepOpen) {
      // 保持 busy 直到卸载：退场期间不再接受第二次执行
      if (result.afterClose) onAfterClose(result.afterClose)
      onOpenChange(false)
      return
    }
    busyRef.current = false
    setBusy(false)
    if (!result.ok) setError(result.error ?? text.failed)
  }

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      move(1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      move(-1)
      return
    }
    if (
      shouldExecuteOnEnter({
        key: event.key,
        isComposing: event.nativeEvent.isComposing,
        keyCode: event.nativeEvent.keyCode
      })
    ) {
      event.preventDefault()
      const item = options[safeIndex]
      if (item) void execute(item)
    }
  }

  return (
    <CommandSurface isOpen={isOpen} onOpenChange={onOpenChange} aria-label={text.paletteLabel} className="cmd-surface" reopenShortcut="commandPalette">
      <CommandSurfaceHeader>
        <InputGroup>
          <InputGroupAddon align="start">
            <Search size={16} aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label={text.paletteLabel}
            aria-expanded="true"
            aria-controls="cmd-list"
            aria-autocomplete="list"
            aria-activedescendant={safeIndex >= 0 ? `cmd-opt-${safeIndex}` : undefined}
            placeholder={text.placeholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            autoComplete="off"
            spellCheck={false}
            data-testid="v3-command-input"
          />
          {query || busy ? (
            <InputGroupAddon align="end">
              {busy ? <Spinner label={text.busy} size="sm" /> : null}
              {query ? (
                <IconButton size="xs" aria-label={text.clear} excludeFromTabOrder onPress={() => setQuery('')}>
                  <X size={14} />
                </IconButton>
              ) : null}
            </InputGroupAddon>
          ) : null}
        </InputGroup>
      </CommandSurfaceHeader>

      <CommandSurfaceBody>
        <div ref={listRef} id="cmd-list" className="cmd-list" role="listbox" aria-label={text.paletteLabel}>
          {options.length === 0 ? (
            <EmptyState size="sm" title={emptyTitle(parsed.mode, trimmedTerm, text, fileSearch, sessionSearch, !!owner?.cwd, canRunShell)} data-testid="v3-command-empty" />
          ) : (
            groups.map((section) => (
              <div key={section.group} className="cmd-group" role="group" aria-label={groupLabel(section.group, text)}>
                <div className="cmd-group__label" aria-hidden="true">
                  {groupLabel(section.group, text)}
                </div>
                {section.items.map((item) => {
                  const index = optionIndex.get(item.id) ?? -1
                  const active = index === safeIndex
                  const aside = item.disabled && item.reason ? item.reason : item.meta
                  const ItemIcon = commandIcon(item, theme)
                  return (
                    <ListRow
                      key={item.id}
                      id={index >= 0 ? `cmd-opt-${index}` : undefined}
                      role="option"
                      tabIndex={-1}
                      aria-selected={active}
                      aria-disabled={item.disabled || undefined}
                      muted={item.disabled}
                      hoverHighlight={false}
                      data-active={active ? 'true' : undefined}
                      data-selected={active ? '' : undefined}
                      className="cmd-option"
                      icon={<ItemIcon size={16} />}
                      description={item.description ? renderHighlightedSnippet(item.description, item.matchQuery) : undefined}
                      trailing={
                        aside || item.shortcut?.length ? (
                          <>
                            {aside ? <span className={item.filePath ? 'cmd-option__meta ui-meta-num' : 'cmd-option__meta'} title={item.filePath}>{aside}</span> : null}
                            {item.shortcut?.length ? <KbdGroup keys={item.shortcut} /> : null}
                          </>
                        ) : undefined
                      }
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseMove={() => {
                        if (index >= 0 && index !== safeIndex) setActiveIndex(index)
                      }}
                      onClick={() => void execute(item)}
                    >
                      {item.label}
                    </ListRow>
                  )
                })}
              </div>
            ))
          )}
        </div>
      </CommandSurfaceBody>

      {(parsed.mode === 'file' || parsed.mode === 'content') && fileSearch.truncated && options.length > 0 ? (
        <Notice compact className="cmd-error">
          {text.contentTruncated}
        </Notice>
      ) : null}

      {error ? (
        <Notice tone="fail" compact className="cmd-error">
          {error}
        </Notice>
      ) : null}

      <CommandSurfaceFooter aria-hidden="true" className="cmd-foot">
        <span className="cmd-foot__item">
          <Kbd>Enter</Kbd>
          {text.footRun}
        </span>
        <span className="cmd-foot__tips" data-testid="v3-command-tips">
          {PALETTE_TIP_PREFIXES.map((prefix) => (
            <PrefixTip key={prefix} prefix={prefix} label={text.tipLabels[prefix]} active={parsed.mode === prefixMode(prefix)} />
          ))}
          <PrefixTip prefix="?" label={text.tipLabels['?']} active={parsed.mode === 'help'} />
        </span>
      </CommandSurfaceFooter>
    </CommandSurface>
  )
}

function PrefixTip({ prefix, label, active }: { prefix: CommandPrefix; label: string; active: boolean }): ReactElement {
  return (
    <span className="cmd-foot__item cmd-foot__tip" data-active={active ? 'true' : undefined}>
      <Kbd>{prefix}</Kbd>
      {label}
    </span>
  )
}

function roleLabel(role: string, text: ReturnType<typeof commandText>): string {
  if (role === 'assistant') return text.roleAssistant
  if (role === 'bash') return text.roleBash
  return text.roleUser
}

function renderHighlightedSnippet(snippet: string, query?: string): ReactElement {
  const parts = query ? splitSnippet(snippet, query) : [{ text: snippet, hit: false }]
  return (
    <>
      {parts.map((part, idx) =>
        part.hit ? (
          <mark key={idx} className="cmd-option__mark">
            {part.text}
          </mark>
        ) : (
          <span key={idx}>{part.text}</span>
        )
      )}
    </>
  )
}

function emptyTitle(
  mode: PaletteMode,
  term: string,
  text: ReturnType<typeof commandText>,
  search: PaletteFileSearch,
  sessionSearch: PaletteSessionSearch,
  hasProject: boolean,
  canRunShell: boolean
): string {
  if (mode === 'shell') return canRunShell ? text.shellHint : text.shellNoSession
  if (mode === 'file' || mode === 'content') {
    if (!hasProject) return text.fileNoProject
    if (!term) return mode === 'file' ? text.fileHint : text.contentHint
    if (search.phase !== 'done') return text.fileSearching
    if (search.issue === 'pattern') return text.contentPattern
    if (search.issue) return text.fileFailed
    return mode === 'file' ? text.fileEmpty : text.contentEmpty
  }
  if (mode === 'message') {
    if (!term) return text.messageHint
    if (sessionSearch.phase === 'searching') return text.messageSearching
    if (sessionSearch.failed) return text.messageFailed
    return text.messageEmpty
  }
  if (term && sessionSearch.phase === 'searching') return text.messageSearching
  return text.empty
}

function groupLabel(group: CommandItem['group'], text: ReturnType<typeof commandText>): string {
  switch (group) {
    case 'common':
      return text.groupCommon
    case 'recent':
      return text.groupRecent
    case 'shell':
      return text.groupShell
    case 'session':
      return text.groupSession
    case 'message':
      return text.groupMessage
    case 'globalMessage':
      return text.groupGlobalMessage
    case 'help':
      return text.groupHelp
    case 'file':
      return text.groupFile
    case 'content':
      return text.groupContent
    default:
      return text.groupAction
  }
}

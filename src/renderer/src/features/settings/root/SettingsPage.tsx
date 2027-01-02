import {
  Suspense,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type KeyboardEvent,
  type ReactElement
} from 'react'
import {
  BarChart3,
  Bell,
  Bot,
  Brain,
  Clock,
  Code2,
  FileCode,
  Folder,
  GitBranch,
  Globe,
  HardDrive,
  Info,
  KeyRound,
  Keyboard,
  Link2,
  Moon,
  Plug,
  Puzzle,
  ScrollText,
  Settings2,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Wrench
} from '../../../ui/icons'
import { useI18n } from '../../../i18n'
import { Button, SettingsAlert } from '../coss/kit'
import { useStore } from '../../../state/store'
import { useVoicePluginInstalled } from '../../../state/installed-plugins'
import {
  SettingsDialog,
  SettingsNav,
  SettingsNavGroup,
  SettingsNavItem,
  SettingsSearch,
  SettingsTab,
  SettingsTabBar,
  useSettingsNarrow,
  type SettingsSearchResult
} from '../../../ui'
import { AppearanceSettings } from '../appearance/AppearanceSettings'
import { ShortcutsSettings } from '../shortcuts/ShortcutsSettings'
import { BrowserSettings } from '../browser/BrowserSettings'
import { ProjectsSettings } from '../projects/ProjectsSettings'
import { MemorySettings } from '../projects/ProjectMemorySettings'
import { AboutSettings, DataSettings, DevicesSettings, GeneralSettings, NotificationsSettings, SecuritySettings, SessionSettings } from '../general'
import { CodeViewSettings } from '../codeview/CodeViewSettings'
import { useUiV3 } from '../../../state/ui-v3'
import { settingsText, type SettingsText } from '../settings-text'
import {
  SETTINGS_GROUP_ICON,
  groupSettingsNav,
  resolveLegacyView,
  settingsNavEntries,
  type CapabilitiesTabId,
  type SettingsIconId,
  type SettingsNavEntry,
  type SettingsNavGroupId,
  type SettingsSectionId
} from '../types'
import { getSettingsRequest, lastSettingsSection, rememberSettingsSection, subscribeSettingsRequest } from './deep-link'
import { SECTION_LABEL, capabilitiesTabOfView, settingsNavLabel } from './nav-label'
import { SETTINGS_SEARCH_ENTRIES } from '../search/entries'
import {
  getSettingReveal,
  isSettingRevealPending,
  markSettingRevealHandled,
  type SettingsRevealTarget,
  matchSettings,
  requestSettingReveal,
  settingSelector,
  subscribeSettingReveal,
  type SettingsSearchEntry
} from '../search/search-model'
import { preloadable } from '../../../lib/preloadable'
import '../settings.css'

const modelsSettings = preloadable(async () => ({ default: (await import('../models/index')).ModelsSettings }))
const capabilitiesSettings = preloadable(async () => ({ default: (await import('../capabilities/index')).CapabilitiesSettings }))
const codeSettings = preloadable(async () => ({ default: (await import('../capabilities/index')).CodeSettings }))
const ModelsSettings = modelsSettings.Component
const CapabilitiesSettings = capabilitiesSettings.Component
const CodeSettings = codeSettings.Component

export function preloadSettingsSections(): Promise<unknown> {
  return Promise.all([modelsSettings.preload(), capabilitiesSettings.preload(), codeSettings.preload()])
}

const ICON_SIZE = 16

const SECTION_ICON: Record<SettingsIconId, ReactElement> = {
  moon: <Moon size={ICON_SIZE} aria-hidden />,
  clock: <Clock size={ICON_SIZE} aria-hidden />,
  brain: <Brain size={ICON_SIZE} aria-hidden />,
  bell: <Bell size={ICON_SIZE} aria-hidden />,
  key: <KeyRound size={ICON_SIZE} aria-hidden />,
  sparkles: <Sparkles size={ICON_SIZE} aria-hidden />,
  shield: <Shield size={ICON_SIZE} aria-hidden />,
  smartphone: <Smartphone size={ICON_SIZE} aria-hidden />,
  'hard-drive': <HardDrive size={ICON_SIZE} aria-hidden />,
  chart: <BarChart3 size={ICON_SIZE} aria-hidden />,
  keyboard: <Keyboard size={ICON_SIZE} aria-hidden />,
  info: <Info size={ICON_SIZE} aria-hidden />,
  scroll: <ScrollText size={ICON_SIZE} aria-hidden />,
  plug: <Plug size={ICON_SIZE} aria-hidden />,
  wrench: <Wrench size={ICON_SIZE} aria-hidden />,
  puzzle: <Puzzle size={ICON_SIZE} aria-hidden />,
  'git-branch': <GitBranch size={ICON_SIZE} aria-hidden />,
  folder: <Folder size={ICON_SIZE} aria-hidden />,
  globe: <Globe size={ICON_SIZE} aria-hidden />,
  sliders: <SlidersHorizontal size={ICON_SIZE} aria-hidden />,
  'file-code': <FileCode size={ICON_SIZE} aria-hidden />,
  settings: <Settings2 size={ICON_SIZE} aria-hidden />,
  bot: <Bot size={ICON_SIZE} aria-hidden />,
  code: <Code2 size={ICON_SIZE} aria-hidden />,
  link: <Link2 size={ICON_SIZE} aria-hidden />
}

const GROUP_LABEL: Partial<Record<SettingsNavGroupId, keyof SettingsText>> = {
  general: 'groupGeneral',
  agents: 'groupAgents',
  code: 'groupCode',
  connections: 'groupConnections',
  maintenance: 'groupMaintenance'
}

const NAV_ENTRIES = settingsNavEntries()
const NAV_GROUPS = groupSettingsNav(NAV_ENTRIES)
// 个人主页不在侧栏里，只在搜索结果中出现
const USAGE_NAV: SettingsNavEntry = { key: 'usage', section: 'usage', group: 'maintenance', icon: 'chart' }
const SUGGESTED_ENTRIES = ['appearance-theme', 'appearance-language', 'notifications-system'] as const
// 设置项搬过页后，按旧页名发来的定位请求（openSettings('about') + 定位开机自启）照样落到新页
const SETTING_HOME = new Map<string, SettingsSearchEntry>(SETTINGS_SEARCH_ENTRIES.map((entry) => [entry.id, entry]))
// 窄窗按组切换时回到这组上次看的那页
const lastEntryOfGroup = new Map<SettingsNavGroupId, string>()

const REVEAL_FRAMES = 90
const REVEAL_SETTLE_MS = 240
const FLASH_MS = 1950
const SEARCH_CHILDREN = 2

let lastCapabilitiesTab: CapabilitiesTabId = 'skills'

function navTestId(entry: SettingsNavEntry): string {
  return entry.tab ? `caps-tab-${entry.tab}` : `v3-settings-nav-${entry.section}`
}

function entryKeyOf(section: SettingsSectionId, tab?: string): string {
  return section === 'capabilities' ? `capabilities-${tab ?? 'skills'}` : section
}

interface SearchTarget {
  entry?: SettingsSearchEntry
  nav: SettingsNavEntry
}

function revealAnchor(node: HTMLElement): { anchor: HTMLElement; folded: boolean } {
  if (!node.closest('[inert]')) return { anchor: node, folded: false }
  let anchor: HTMLElement | null = null
  for (const row of Array.from(node.ownerDocument.querySelectorAll<HTMLElement>('[data-setting-id]'))) {
    if (row === node) break
    if (!row.closest('[inert]')) anchor = row
  }
  return { anchor: anchor ?? node, folded: true }
}

function movedRevealHome(target: SettingsRevealTarget | null): SettingsSearchEntry | null {
  if (!target || !isSettingRevealPending(target)) return null
  const home = SETTING_HOME.get(target.id)
  if (!home || home.section === 'usage' || (home.section === target.section && (home.tab ?? undefined) === target.tab)) return null
  return home
}

function useRevealScroll(foldedHint: string): void {
  const target = useSyncExternalStore(subscribeSettingReveal, getSettingReveal, getSettingReveal)
  useEffect(() => {
    if (!target || !isSettingRevealPending(target)) return
    let frame = 0
    let tries = 0
    let settle: ReturnType<typeof setTimeout> | undefined
    let flash: ReturnType<typeof setTimeout> | undefined
    const seek = (): void => {
      const node = document.querySelector<HTMLElement>(settingSelector(target.id))
      if (!node) {
        if (++tries < REVEAL_FRAMES) frame = requestAnimationFrame(seek)
        return
      }
      settle = setTimeout(() => {
        markSettingRevealHandled(target)
        const { anchor, folded } = revealAnchor(node)
        anchor.scrollIntoView({ block: 'center' })
        if (anchor.tabIndex < 0) anchor.tabIndex = -1
        anchor.focus({ preventScroll: true })
        anchor.setAttribute('data-flash', '1')
        if (folded) useStore.getState().notify('info', foldedHint)
        flash = setTimeout(() => anchor.removeAttribute('data-flash'), FLASH_MS)
      }, REVEAL_SETTLE_MS)
    }
    frame = requestAnimationFrame(seek)
    return () => {
      cancelAnimationFrame(frame)
      if (settle) clearTimeout(settle)
      if (flash) clearTimeout(flash)
    }
  }, [target, foldedHint])
}

function SettingsLoading({ label }: { label: string }): ReactElement {
  return (
    <div className="flex flex-col gap-3 py-3" role="status">
      <span className="v3-visually-hidden">{label}</span>
      <span className="h-5 w-1/3 animate-pulse rounded-md bg-muted motion-reduce:animate-none" aria-hidden="true" />
      <span className="h-5 w-2/3 animate-pulse rounded-md bg-muted motion-reduce:animate-none" aria-hidden="true" />
      <span className="h-5 w-full animate-pulse rounded-md bg-muted motion-reduce:animate-none" aria-hidden="true" />
    </div>
  )
}

function SubmoduleHost<P extends object>({
  component: Host,
  props
}: {
  component: ComponentType<P>
  props: P
}): ReactElement {
  const { lang } = useI18n()
  const text = settingsText(lang)

  return (
    <Suspense fallback={<SettingsLoading label={text.loading} />}>
      <Host {...props} />
    </Suspense>
  )
}

function LegacyNotice({
  view,
  onDismiss,
  onBack
}: {
  view: string
  onDismiss: () => void
  onBack?: () => void
}): ReactElement {
  const { lang } = useI18n()
  const text = settingsText(lang)
  const body = text.unknownBody.replace('{view}', view || text.unknownTitle)

  return (
    <section className="flex min-w-0 flex-col gap-4" data-testid="settings-legacy">
      <SettingsAlert tone="info">{body}</SettingsAlert>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={onDismiss}>
          {text.backToAppearance}
        </Button>
        {onBack ? (
          <Button variant="ghost" onClick={onBack}>
            {text.backToChat}
          </Button>
        ) : null}
      </div>
    </section>
  )
}

const SettingsSectionContent = memo(function SettingsSectionContent({ section, capsTab, setCapsTab, onShowOnboarding, onMemoryPending }: {
  section: SettingsSectionId
  capsTab: CapabilitiesTabId
  setCapsTab: (tab: CapabilitiesTabId) => void
  onShowOnboarding?: () => void
  onMemoryPending: (count: number) => void
}): ReactElement | null {
  switch (section) {
    case 'general': return <GeneralSettings />
    case 'appearance': return <AppearanceSettings />
    case 'codeview': return <CodeViewSettings />
    case 'session': return <SessionSettings />
    case 'notifications': return <NotificationsSettings />
    case 'models': return <SubmoduleHost component={ModelsSettings} props={{}} />
    case 'capabilities': return <SubmoduleHost component={CapabilitiesSettings} props={{ tab: capsTab, onTabChange: setCapsTab }} />
    case 'code': return <SubmoduleHost component={CodeSettings} props={{}} />
    case 'projects': return <ProjectsSettings />
    case 'memory': return <MemorySettings onPending={onMemoryPending} />
    case 'shortcuts': return <ShortcutsSettings />
    case 'browser': return <BrowserSettings />
    case 'security': return <SecuritySettings />
    case 'devices': return <DevicesSettings />
    case 'data': return <DataSettings />
    case 'about': return <AboutSettings onShowOnboarding={onShowOnboarding} />
    default: return null
  }
})

export interface SettingsPageProps {
  isOpen?: boolean
  onClose: () => void
  onShowOnboarding?: () => void
}

export function SettingsPage({ isOpen = true, onClose, onShowOnboarding }: SettingsPageProps): ReactElement {
  const { lang } = useI18n()
  const text = settingsText(lang)
  const settingsReady = useStore((s) => !!s.settings)
  const request = useSyncExternalStore(subscribeSettingsRequest, getSettingsRequest)
  const narrow = useSettingsNarrow()
  const [section, setSection] = useState<SettingsSectionId>(lastSettingsSection)
  const [capsTab, setCapsTab] = useState<CapabilitiesTabId>(lastCapabilitiesTab)
  const [legacy, setLegacy] = useState<{ view: string } | null>(null)
  const [query, setQuery] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const sectionLabel = useCallback((id: SettingsSectionId): string => text[SECTION_LABEL[id]], [text])
  const navLabel = useCallback((entry: SettingsNavEntry): string => settingsNavLabel(entry, text), [text])
  useRevealScroll(text.revealFolded)
  const voiceInstalled = useVoicePluginInstalled()
  const searchEntries = useMemo(
    () => SETTINGS_SEARCH_ENTRIES.filter((entry) => entry.requires !== 'voice-plugin' || voiceInstalled),
    [voiceInstalled]
  )

  const search = useMemo(() => {
    const targets = new Map<string, SearchTarget>()
    const results: SettingsSearchResult[] = []
    const suggestions: SettingsSearchResult[] = []
    const needle = query.trim().toLowerCase()
    if (!needle) return { results, targets, suggestions }
    const hits = matchSettings(searchEntries, query, lang, sectionLabel, 60)
    const order: string[] = []
    const byNav = new Map<string, SettingsSearchEntry[]>()
    for (const entry of NAV_ENTRIES) {
      if (navLabel(entry).toLowerCase().includes(needle)) {
        order.push(entry.key)
        byNav.set(entry.key, [])
      }
    }
    for (const hit of hits) {
      const key = entryKeyOf(hit.section, hit.tab)
      if (!byNav.has(key)) {
        order.push(key)
        byNav.set(key, [])
      }
      byNav.get(key)?.push(hit)
    }
    for (const key of order) {
      const nav = NAV_ENTRIES.find((entry) => entry.key === key) ?? (key === USAGE_NAV.key ? USAGE_NAV : undefined)
      if (!nav) continue
      const entries = byNav.get(key) ?? []
      const heading = navLabel(nav)
      const pageHit = heading.toLowerCase().includes(needle)
      const leading = results.length === 0
      const hitKey = `${key}:hit`
      targets.set(hitKey, { nav })
      results.push({
        key: hitKey,
        kind: 'hit',
        icon: SECTION_ICON[nav.icon],
        primary: heading,
        label: heading,
        'data-testid': `settings-hit-${key}`
      })
      const limit = pageHit ? SEARCH_CHILDREN : SEARCH_CHILDREN + 1
      for (const [index, entry] of entries.slice(0, limit).entries()) {
        const label = lang === 'en-US' ? entry.en : entry.zh
        const childKey = `${key}:${entry.id}`
        targets.set(childKey, { entry, nav })
        results.push({
          key: childKey,
          kind: 'child',
          primary: label,
          label: text.searchIn.replace('{label}', label).replace('{section}', heading),
          preferred: leading && index === 0 && !pageHit ? true : undefined,
          'data-testid': `settings-hit-${entry.id}`
        })
      }
      const more = entries.length - limit
      if (more > 0) {
        const moreKey = `${key}:more`
        targets.set(moreKey, { nav })
        const moreText = text.searchMore.replace('{count}', String(more))
        results.push({ key: moreKey, kind: 'more', primary: moreText, label: `${moreText} · ${heading}` })
      }
    }
    if (results.length === 0) {
      for (const id of SUGGESTED_ENTRIES) {
        const entry = searchEntries.find((item) => item.id === id)
        const nav = entry && NAV_ENTRIES.find((item) => item.key === entryKeyOf(entry.section, entry.tab))
        if (!entry || !nav) continue
        const label = lang === 'en-US' ? entry.en : entry.zh
        const key = `suggest:${id}`
        targets.set(key, { entry, nav })
        suggestions.push({
          key,
          kind: 'hit',
          icon: SECTION_ICON[nav.icon],
          primary: label,
          secondary: navLabel(nav),
          label: text.searchIn.replace('{label}', label).replace('{section}', navLabel(nav)),
          'data-testid': `settings-suggest-${id}`
        })
      }
    }
    return { results, targets, suggestions }
  }, [query, lang, sectionLabel, navLabel, text, searchEntries])

  useEffect(() => {
    if (!request) return
    const tab = capabilitiesTabOfView(request.view)
    if (tab) {
      setSection('capabilities')
      setCapsTab(tab)
      setLegacy(null)
      return
    }
    const resolved = resolveLegacyView(request.view)
    if (resolved.kind === 'section' && resolved.section === 'usage') {
      useStore.getState().closeSettings()
      useUiV3.getState().navigate({ name: 'usage' })
    } else if (resolved.kind === 'section') {
      setSection(resolved.section)
      setLegacy(null)
    } else {
      setLegacy({ view: resolved.view })
    }
  }, [request])

  const revealTarget = useSyncExternalStore(subscribeSettingReveal, getSettingReveal, getSettingReveal)
  useEffect(() => {
    const home = movedRevealHome(revealTarget)
    if (!home) return
    setSection(home.section)
    if (home.tab) setCapsTab(home.tab as CapabilitiesTabId)
    setLegacy(null)
  }, [revealTarget, request])

  useEffect(() => {
    if (narrow) return
    const focusSearch = (): void => {
      const input = searchInput.current
      if (!input) return
      const active = document.activeElement
      const dialog = input.closest('.ui-settings')
      if (active && active !== input && dialog?.contains(active) && !active.matches('.ui-settings-dialog')) return
      input.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
    }
    const frame = requestAnimationFrame(focusSearch)
    return () => cancelAnimationFrame(frame)
  }, [narrow])

  const sectionMounted = useRef(false)
  useEffect(() => {
    rememberSettingsSection(section)
    if (!sectionMounted.current) {
      sectionMounted.current = true
      return
    }
    content.current?.closest('.ui-settings__content')?.scrollTo({ top: 0 })
  }, [section, capsTab])

  useEffect(() => {
    lastCapabilitiesTab = capsTab
  }, [capsTab])

  const selectEntry = useCallback((entry: SettingsNavEntry): void => {
    setSection(entry.section)
    if (entry.tab) setCapsTab(entry.tab)
    setLegacy(null)
    content.current?.closest('.ui-settings__content')?.scrollTo({ top: 0 })
  }, [])
  const openAppearance = useCallback((): void => {
    setSection('appearance')
    setLegacy(null)
  }, [])
  const chooseResult = useCallback(
    (result: SettingsSearchResult): void => {
      const target = search.targets.get(result.key)
      if (!target) return
      setQuery('')
      if (target.nav.section === 'usage') {
        useStore.getState().closeSettings()
        useUiV3.getState().navigate({ name: 'usage' })
        return
      }
      setLegacy(null)
      setSection(target.nav.section)
      if (target.nav.tab) setCapsTab(target.nav.tab)
      if (target.entry) requestSettingReveal(target.entry)
    },
    [search]
  )
  const onDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing) return
    const target = event.target as HTMLElement
    const typing = target.matches('input, textarea, select') || target.isContentEditable
    const slash = event.key === '/' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey
    const find = !event.altKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f'
    if (!(slash || find)) return
    event.preventDefault()
    event.stopPropagation()
    searchInput.current?.focus()
    searchInput.current?.select()
  }

  const [memoryPending, setMemoryPending] = useState(0)
  useEffect(() => {
    let alive = true
    void window.yan?.projectMemory?.().then((v) => { if (alive) setMemoryPending(v?.pending ?? 0) }).catch(() => undefined)
    return () => { alive = false }
  }, [section])

  const isCurrent = useCallback((entry: SettingsNavEntry): boolean =>
    !legacy && entry.section === section && (!entry.tab || entry.tab === capsTab), [legacy, section, capsTab])

  const navGroups = useMemo(() => NAV_GROUPS.map(({ group, entries }) => {
    const labelKey = GROUP_LABEL[group]
    return (
      <SettingsNavGroup key={group} title={labelKey ? text[labelKey] : undefined}>
        {entries.map((entry) => (
          <SettingsNavItem
            key={entry.key}
            icon={SECTION_ICON[entry.icon]}
            label={entry.section === 'memory' && memoryPending > 0 ? `${navLabel(entry)} · ${memoryPending}` : navLabel(entry)}
            current={isCurrent(entry)}
            onPress={() => selectEntry(entry)}
            data-testid={navTestId(entry)}
          />
        ))}
      </SettingsNavGroup>
    )
  }), [text, navLabel, isCurrent, selectEntry, memoryPending])

  const searchField = (
    <SettingsSearch
      ref={searchInput}
      value={query}
      onChange={setQuery}
      results={search.results}
      onSelect={chooseResult}
      label={text.searchLabel}
      placeholder={text.searchPlaceholder}
      resultsLabel={text.searchResults}
      emptyLabel={text.searchEmpty}
      emptyHint={text.searchEmptyHint}
      suggestions={search.suggestions}
      data-testid="settings-search"
    />
  )

  const nav = (
    <SettingsNav label={text.navLabel} search={searchField}>
      {navGroups}
    </SettingsNav>
  )

  const currentEntry = NAV_ENTRIES.find((entry) => isCurrent(entry))
  const currentGroup: SettingsNavGroupId = currentEntry?.group ?? NAV_ENTRIES.find((entry) => entry.section === section)?.group ?? 'general'
  useEffect(() => {
    if (currentEntry) lastEntryOfGroup.set(currentEntry.group, currentEntry.key)
  }, [currentEntry])

  // 窄窗两级：先选组（图标），再在组内页签里选页；一组最多七页，不用横滚找
  const narrowNav = useMemo(() => {
    const pages = NAV_GROUPS.find((item) => item.group === currentGroup)?.entries ?? []
    return (
      <>
        <SettingsTabBar label={text.navGroupsLabel} kind="groups">
          {NAV_GROUPS.map(({ group, entries }) => {
            const labelKey = GROUP_LABEL[group]
            return (
              <SettingsTab
                key={group}
                icon={SECTION_ICON[SETTINGS_GROUP_ICON[group]]}
                label={labelKey ? text[labelKey] : group}
                selected={!legacy && group === currentGroup}
                onPress={() => {
                  const remembered = lastEntryOfGroup.get(group)
                  const entry = entries.find((item) => item.key === remembered) ?? entries[0]
                  if (entry) selectEntry(entry)
                }}
                data-testid={`v3-settings-group-${group}`}
              />
            )
          })}
        </SettingsTabBar>
        <SettingsTabBar key={currentGroup} label={text.navLabel}>
          {pages.map((entry) => (
            <SettingsTab
              key={entry.key}
              label={navLabel(entry)}
              selected={isCurrent(entry)}
              onPress={() => selectEntry(entry)}
              data-testid={navTestId(entry)}
            />
          ))}
        </SettingsTabBar>
      </>
    )
  }, [text, navLabel, isCurrent, selectEntry, currentGroup, legacy])

  const pageTitle = currentEntry ? navLabel(currentEntry) : sectionLabel(section)

  return (
    <SettingsDialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={legacy ? text.title : `${text.title} / ${pageTitle}`}
      closeLabel={text.close}
      nav={nav}
      narrowNav={<>{searchField}{narrowNav}</>}
      narrow={narrow}
      onKeyDown={onDialogKeyDown}
      data-testid="settings-root"
    >
      {!settingsReady ? (
        <SettingsLoading label={text.loading} />
      ) : (
        <div
          className="settings-main__col"
          key={legacy ? 'legacy' : section === 'capabilities' ? `capabilities-${capsTab}` : section}
          ref={content}
          data-page={legacy ? 'legacy' : section}
        >
          {legacy ? null : <h2 className="v3-visually-hidden settings-main__title">{pageTitle}</h2>}
          {legacy ? (
            <LegacyNotice view={legacy.view} onDismiss={openAppearance} onBack={onClose} />
          ) : (
            <SettingsSectionContent section={section} capsTab={capsTab} setCapsTab={setCapsTab} onShowOnboarding={onShowOnboarding} onMemoryPending={setMemoryPending} />
          )}
        </div>
      )}
    </SettingsDialog>
  )
}

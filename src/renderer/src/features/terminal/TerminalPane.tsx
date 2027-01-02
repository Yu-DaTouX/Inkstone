import { memo, useCallback, useEffect, useMemo, useRef, useState, type JSX, type MouseEvent as ReactMouseEvent } from 'react'
import { Plus, RefreshCw, SquareTerminal } from '../../ui/icons'
import { Badge, Button, EmptyState, KbdGroup, MiddleTruncate, Notice, PaneHeader, type BadgeTone } from '../../ui'
import { Menu, MenuItem, MenuPopup, MenuSeparator } from '../../ui-coss/menu'
import { ConfirmDialog } from '../../ui-coss/form-dialogs'
import { PaneTitle, PaneTools, usePaneChrome, usePaneSubTabs } from '../workbench/pane-chrome'
import { useI18n, useT } from '../../i18n'
import { resourceOwner } from '../../state/resource-owners'
import { useStore } from '../../state/store'
import { useTerminalJobs } from '../../state/terminal-jobs'
import { panelKeyFor, terminalTabIds, terminalTabSurface, usePanelActions, usePanelPane, useRightPanel } from '../../state/right-panel'
import { showPreview } from '../workbench/preview-bindings'
import { isMacPlatform, resolveTerminalPath, terminalSelectionBlock, type TerminalFileLink, type TerminalLinkMatch } from './terminal-links'
import { terminalText, type TerminalText } from './terminal-text'
import { selectOwnedTerminals } from './terminal-session'
import type { TerminalAdopt, TerminalViewState } from './terminal-session'
import {
  canAddTerminalTab,
  findTerminalTabKey,
  checkedTerminalKeys,
  othersThan,
  pickActiveAfterClose,
  terminalTabNames
} from './terminal-tabs'
import { terminalViewStore, type TerminalViewSettings } from './terminal-view'
import { TerminalTabView, type TerminalTabHandle, type TerminalTabViewProps } from './TerminalTabView'
import { createTerminalPaneJobsSelector, isLiveAgentJob, terminalAwaitingConfirm } from './terminal-pane-state'
import { TerminalTabStrip, type TerminalTabItem } from './TerminalTabStrip'
import { TerminalFindBar } from './TerminalFindBar'
import { TerminalViewMenu } from './TerminalViewMenu'
import type { TerminalFindDirection } from './terminal-find'
import { useTicker } from '../session/subagent-actions'
import { formatDuration } from '../../../../shared/duration'
import { onActivateTerminal } from './terminal-activate'
import { onTerminalTabRequest } from './terminal-requests'
import { useTerminalAgentActivity, useTerminalAgentSeen } from './terminal-agent-activity'
import type { TerminalPaneProps } from '../workbench/types'
import type { DragStart } from '../sidebar/session-drag'
import type { TerminalAvailability, TerminalProcessEntry, TerminalProcessList, TerminalProgramStatus, TerminalSnapshot } from '../../../../shared/ipc'
import './terminal.css'

function statusOf(state: TerminalViewState | undefined): { key: 'term.running' | 'term.waitPermission' | 'term.waitAnswer' | 'term.waitAuth' | 'term.wait' | 'term.ok' | 'term.error' | 'term.idle'; tone: BadgeTone; progress?: number } | null {
  const status: TerminalProgramStatus | undefined = state?.status
  if (!status || status.state === 'clear') return null
  if (state?.phase === 'exited' && status.state !== 'done' && status.state !== 'error') return null
  switch (status.state) {
    case 'working':
      return {
        key: 'term.running',
        tone: 'accent',
        ...(typeof status.progress === 'number' && Number.isFinite(status.progress) && status.progress >= 0 && status.progress <= 100
          ? { progress: Math.round(status.progress) }
          : {})
      }
    case 'blocked':
      return {
        key: status.kind === 'permission' ? 'term.waitPermission' : status.kind === 'question' ? 'term.waitAnswer' : status.kind === 'auth' ? 'term.waitAuth' : 'term.wait',
        tone: 'ask'
      }
    case 'done':
      return { key: 'term.ok', tone: 'ok' }
    case 'error':
      return { key: 'term.error', tone: 'fail' }
    case 'idle':
      return { key: 'term.idle', tone: 'neutral' }
    default:
      return null
  }
}

interface TabSeed {
  key: string
  adopt: TerminalAdopt
}

type PanePhase = 'idle' | 'loading' | 'inactive' | 'unavailable' | 'error' | 'ready'

interface CloseRequest {
  checked: Map<string, string | null>
  keep: string | null
  processes: TerminalProcessEntry[]
  more: number
  jobs: string[]
}

const BELL_FLASH_MS = 1200
const FIND_DELAY = 120
const LINK_CACHE_MS = 15000
const LINK_CACHE_MAX = 200
const NO_PROCESSES: TerminalProcessList = { ok: false, processes: [] }
const PROCESS_POLL_MS = 4000

const TerminalHost = memo(function TerminalHost({ registerHandle, ...props }: TerminalTabViewProps & { registerHandle: (key: string, handle: TerminalTabHandle | null) => void }): JSX.Element {
  const { tabKey } = props
  const ref = useCallback((handle: TerminalTabHandle | null) => registerHandle(tabKey, handle), [registerHandle, tabKey])
  return <TerminalTabView {...props} ref={ref} />
})

function processLabel(list: TerminalProcessList): string | null {
  if (!list.ok) return null
  const first = list.processes[0]
  if (!first) return (list.more ?? 0) > 0 ? '' : null
  return first.name.replace(/\.exe$/i, '')
}

function AgentJobBadge({ startedAt, text }: { startedAt: number; text: TerminalText }): JSX.Element {
  const now = useTicker(true)
  return (
    <Badge tone="accent" className="term-pane-badge ui-num" title={text.agentJobHint} data-testid="terminal-agent-job">
      {text.agentJob(formatDuration(Math.max(0, now - startedAt), { minSeconds: 1 }))}
    </Badge>
  )
}

function commandRunning(state: TerminalViewState | undefined): boolean {
  return state?.status?.state === 'working' || state?.status?.state === 'blocked'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '')
}

function tabTerminalId(tab: TabSeed, states: Readonly<Record<string, TerminalViewState>>): string | null {
  return states[tab.key]?.terminalId ?? (typeof tab.adopt === 'object' ? tab.adopt.id : null)
}

export function TerminalPane({ owner, visible = true, only }: TerminalPaneProps): JSX.Element {
  const t = useT()
  const { lang } = useI18n()
  const text = useMemo(() => terminalText(lang), [lang])
  const runtimeText = useMemo(() => ({ startFailed: text.startFailed, attachFailed: text.attachFailed, bufferOverflow: text.bufferOverflow }), [text])

  const bodyRef = useRef<HTMLDivElement | null>(null)
  const menuAnchor = useRef<HTMLSpanElement | null>(null)
  const handles = useRef(new Map<string, TerminalTabHandle>())
  const registerHandle = useCallback((key: string, handle: TerminalTabHandle | null): void => {
    if (handle) handles.current.set(key, handle)
    else handles.current.delete(key)
  }, [])
  const ownerRef = useRef(owner)
  ownerRef.current = owner
  const loadedFor = useRef<string | null>(null)
  const loadSeq = useRef(0)
  const localSeq = useRef(0)
  const bellTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const focusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const focusFrame = useRef(0)
  const focusSeq = useRef(0)
  const findTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const [view, setView] = useState<TerminalViewSettings>(() => terminalViewStore().get())
  const [tabs, setTabs] = useState<TabSeed[]>([])
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const panelKey = panelKeyFor(owner.sessionId)
  const detachedKey = useRightPanel((s) => (only ? '' : terminalTabIds(s.byKey[panelKey]).join('|')))
  const detachedRef = useRef<ReadonlySet<string>>(new Set())
  detachedRef.current = new Set(detachedKey ? detachedKey.split('|') : [])
  const onlyRef = useRef(only)
  onlyRef.current = only
  const panel = usePanelActions()
  const inPane = usePanelPane() !== null
  const dropTile = useCallback((): void => {
    const id = onlyRef.current
    if (id && (inPane || useRightPanel.getState().key === panelKeyFor(ownerRef.current.sessionId))) panel.close(terminalTabSurface(id).id)
  }, [panel, inPane])
  const [active, setActive] = useState<string | null>(null)
  const [states, setStates] = useState<Record<string, TerminalViewState>>({})
  const [phase, setPhase] = useState<PanePhase>('idle')
  const [paneError, setPaneError] = useState('')
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findNone, setFindNone] = useState(false)
  const [findMatch, setFindMatch] = useState<{ index: number; total: number } | null>(null)
  const [bell, setBell] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; selection: string } | null>(null)
  const [closing, setClosing] = useState<CloseRequest | null>(null)
  const statesRef = useRef(states)
  statesRef.current = states
  const closeSeq = useRef(0)
  const linkCache = useRef(new Map<string, { at: number; abs: Promise<string | null> }>())
  const labelsRef = useRef(new Map<string, string>())
  const mac = useMemo(() => isMacPlatform(), [])
  const agentActivity = useTerminalAgentActivity()
  const agentSeen = useTerminalAgentSeen()
  const agentOn = (key: string): boolean => agentActivity.has(states[key]?.terminalId ?? key)
  const paneTerminalIds = tabs.map((tab) => states[tab.key]?.terminalId).filter((id): id is string => !!id)
  const selectPaneJobs = useMemo(createTerminalPaneJobsSelector, [])
  const paneJobs = useTerminalJobs((s) => selectPaneJobs(s.jobs, paneTerminalIds))
  const [childProcs, setChildProcs] = useState<Record<string, string | null>>({})
  const childProcsRef = useRef(childProcs)
  childProcsRef.current = childProcs
  const awaitingConfirm = useStore((s) => terminalAwaitingConfirm(s.approvals, owner.sessionId))

  useEffect(() => {
    void useTerminalJobs.getState().load()
  }, [])

  const pollIds = tabs
    .map((tab) => states[tab.key])
    .filter((state): state is TerminalViewState => !!state?.terminalId && state.phase === 'ready' && !state.status)
    .map((state) => state.terminalId as string)
  const pollKey = visible ? pollIds.join('|') : ''

  useEffect(() => {
    if (!pollKey) {
      setChildProcs((previous) => (Object.keys(previous).length ? {} : previous))
      return
    }
    const ids = pollKey.split('|')
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (): Promise<void> => {
      const lists = await Promise.all(ids.map((id) => window.yan.terminal.processes(id).catch(() => NO_PROCESSES)))
      if (!alive) return
      const next: Record<string, string | null> = {}
      ids.forEach((id, index) => {
        next[id] = processLabel(lists[index])
      })
      setChildProcs((previous) => (ids.every((id) => previous[id] === next[id]) && Object.keys(previous).length === ids.length ? previous : next))
      timer = setTimeout(() => void poll(), PROCESS_POLL_MS)
    }
    void poll()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [pollKey])

  useEffect(() => terminalViewStore().subscribe(() => setView(terminalViewStore().get())), [])

  useEffect(() => () => clearTimeout(bellTimer.current), [])

  useEffect(
    () => () => {
      focusSeq.current += 1
      cancelAnimationFrame(focusFrame.current)
      clearTimeout(focusTimer.current)
      clearTimeout(findTimer.current)
    },
    []
  )

  const load = useCallback(async (): Promise<void> => {
    const my = ++loadSeq.current
    const current = ownerRef.current
    if (!current.active) {
      setPhase('inactive')
      return
    }
    setPhase('loading')
    let check: TerminalAvailability
    try {
      check = await window.yan.terminal.available()
    } catch (error) {
      check = { available: false, error: messageOf(error) }
    }
    if (my !== loadSeq.current) return
    if (!check.available) {
      setPaneError(check.error ?? '')
      setPhase('unavailable')
      return
    }
    let list: TerminalSnapshot[]
    try {
      list = await window.yan.terminal.list()
    } catch {
      if (my !== loadSeq.current) return
      setPaneError(text.listFailed)
      setPhase('error')
      return
    }
    if (my !== loadSeq.current) return
    const owned = selectOwnedTerminals(list, current.key, resourceOwner)
    const single = onlyRef.current
    if (single && !owned.some((snapshot) => snapshot.id === single)) {
      setTabs([])
      setActive(null)
      setPhase('ready')
      dropTile()
      return
    }
    const seeds: TabSeed[] = single
      ? [{ key: single, adopt: { id: single } }]
      : owned.filter((snapshot) => !detachedRef.current.has(snapshot.id)).map((snapshot) => ({ key: snapshot.id, adopt: { id: snapshot.id } }))
    if (seeds.length === 0) {
      localSeq.current += 1
      seeds.push({ key: `local-${localSeq.current}`, adopt: 'none' })
    }
    setTabs(seeds)
    setActive((previous) => (previous && seeds.some((seed) => seed.key === previous) ? previous : seeds[seeds.length - 1]?.key ?? null))
    setPhase('ready')
  }, [text.listFailed, dropTile])

  const seenDetached = useRef('')
  useEffect(() => {
    if (only) return
    const before = seenDetached.current ? seenDetached.current.split('|') : []
    seenDetached.current = detachedKey
    const now = new Set(detachedKey ? detachedKey.split('|') : [])
    const gone = new Set(tabsRef.current.filter((tab) => now.has(tabTerminalId(tab, statesRef.current) ?? '')).map((tab) => tab.key))
    if (gone.size) {
      const rest = tabsRef.current.filter((tab) => !gone.has(tab.key))
      setTabs(rest)
      setStates((previous) => {
        const next = { ...previous }
        for (const key of gone) delete next[key]
        return next
      })
      setActive((previous) => (previous && !gone.has(previous) ? previous : rest[rest.length - 1]?.key ?? null))
    }
    const returned = before.filter((id) => !now.has(id))
    if (!returned.length || loadedFor.current !== ownerRef.current.key) return
    const ownerKey = ownerRef.current.key
    void window.yan.terminal
      .list()
      .then((list) => {
        if (ownerRef.current.key !== ownerKey) return
        const back = selectOwnedTerminals(list, ownerKey, resourceOwner).filter(
          (snapshot) => returned.includes(snapshot.id) && !detachedRef.current.has(snapshot.id)
        )
        if (!back.length) return
        setTabs((previous) => [
          ...previous,
          ...back.filter((snapshot) => !findTerminalTabKey(previous, statesRef.current, snapshot.id)).map((snapshot) => ({ key: snapshot.id, adopt: { id: snapshot.id } }))
        ])
        setActive(back[back.length - 1].id)
      })
      .catch(() => undefined)
  }, [detachedKey, only])

  useEffect(() => {
    loadedFor.current = null
    loadSeq.current += 1
    setTabs([])
    setActive(null)
    setStates({})
    setPhase('idle')
    setFindOpen(false)
    setMenu(null)
    setClosing(null)
    closeSeq.current += 1
    linkCache.current.clear()
  }, [owner.key])

  useEffect(() => {
    if (!owner.active) {
      setPhase('inactive')
      return
    }
    if (!visible) return
    if (loadedFor.current === owner.key) return
    loadedFor.current = owner.key
    void load()
  }, [owner.key, owner.active, visible, load])

  const retry = useCallback((): void => {
    loadedFor.current = null
    if (visible && owner.active) {
      loadedFor.current = owner.key
      void load()
    }
  }, [load, owner.active, owner.key, visible])

  const handleState = useCallback((key: string, state: TerminalViewState): void => {
    statesRef.current = { ...statesRef.current, [key]: state }
    setStates(statesRef.current)
  }, [])

  const handleBell = useCallback((key: string): void => {
    setBell(key)
    clearTimeout(bellTimer.current)
    bellTimer.current = setTimeout(() => setBell((current) => (current === key ? null : current)), BELL_FLASH_MS)
  }, [])

  const activeState = active ? states[active] : undefined

  const focusTerminal = useCallback((key: string): void => {
    const hostId = `terminal-host-${key}`
    const seq = (focusSeq.current += 1)
    cancelAnimationFrame(focusFrame.current)
    clearTimeout(focusTimer.current)
    let attempts = 0
    const tryFocus = (): void => {
      if (focusSeq.current !== seq) return
      const handle = handles.current.get(key)
      handle?.focus()
      const focused = document.activeElement?.closest?.('[data-testid^="terminal-host-"]') ?? null
      if (focused?.getAttribute('data-testid') === hostId) return
      attempts += 1
      if (attempts < 10) focusTimer.current = setTimeout(() => {
        focusFrame.current = requestAnimationFrame(tryFocus)
      }, 40)
    }
    focusFrame.current = requestAnimationFrame(tryFocus)
  }, [])

  const selectTab = useCallback(
    (key: string): void => {
      setActive(key)
      focusTerminal(key)
    },
    [focusTerminal]
  )

  useEffect(
    () =>
      onActivateTerminal((key, id) => {
        if (key !== ownerRef.current.key || onlyRef.current) return false
        if (detachedRef.current.has(id)) {
          panel.activate(terminalTabSurface(id).id)
          return true
        }
        const tabKey = findTerminalTabKey(tabs, statesRef.current, id)
        if (!tabKey) return false
        setActive(tabKey)
        focusTerminal(tabKey)
        return true
      }),
    [tabs, focusTerminal, owner.key, only, detachedKey, panel]
  )

  useEffect(
    () =>
      onTerminalTabRequest((request) => {
        if (request.ownerKey !== ownerRef.current.key || onlyRef.current) return
        if (detachedRef.current.has(request.terminalId)) {
          panel.activate(terminalTabSurface(request.terminalId).id)
          return
        }
        if (loadedFor.current !== ownerRef.current.key) {
          loadedFor.current = ownerRef.current.key
          void load()
        }
        const tabKey = findTerminalTabKey(tabs, statesRef.current, request.terminalId)
        if (tabKey) {
          setActive(tabKey)
          return
        }
        if (!canAddTerminalTab(tabs.length)) return
        setTabs((previous) => {
          if (findTerminalTabKey(previous, statesRef.current, request.terminalId) || !canAddTerminalTab(previous.length)) return previous
          return [...previous, { key: request.terminalId, adopt: { id: request.terminalId } }]
        })
        setActive(request.terminalId)
      }),
    [tabs, load]
  )

  const newTab = useCallback((): void => {
    if (onlyRef.current || !canAddTerminalTab(tabs.length)) return
    localSeq.current += 1
    const seed: TabSeed = { key: `local-${localSeq.current}`, adopt: 'none' }
    setTabs((previous) => [...previous, seed])
    setActive(seed.key)
    focusTerminal(seed.key)
  }, [focusTerminal, tabs.length])

  const closeTabNow = useCallback(
    (key: string): void => {
      void handles.current.get(key)?.session()?.kill()
      setTabs((previous) => othersThan(previous, key))
      setStates((previous) => {
        if (!(key in previous)) return previous
        const next = { ...previous }
        delete next[key]
        return next
      })
      setActive(pickActiveAfterClose(tabs.map((tab) => tab.key), key, active))
      if (onlyRef.current) dropTile()
      else if (tabs.length <= 1 && paneChromeRef.current?.setSubTabs) paneChromeRef.current.close?.()
    },
    [active, tabs, dropTile]
  )

  const closeOthersNow = useCallback(
    (key: string, checked: CloseRequest['checked']): void => {
      if (!tabs.some(tab => tab.key === key)) return
      const remove = checkedTerminalKeys(checked, new Map(tabs.map(tab => [tab.key, tabTerminalId(tab, statesRef.current)])))
      for (const target of remove) void handles.current.get(target)?.session()?.kill()
      setTabs(previous => previous.filter(tab => !remove.has(tab.key)))
      setStates(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !remove.has(id))))
      setActive(key)
    },
    [tabs]
  )

  const closeNow = useRef({ closeTabNow, closeOthersNow })
  closeNow.current = { closeTabNow, closeOthersNow }

  const commitClose = useCallback((request: Pick<CloseRequest, 'checked' | 'keep'>): void => {
    if (request.keep) closeNow.current.closeOthersNow(request.keep, request.checked)
    else {
      const key = request.checked.keys().next().value
      if (key && (statesRef.current[key]?.terminalId ?? null) === request.checked.get(key)) closeNow.current.closeTabNow(key)
    }
  }, [])

  const requestClose = useCallback(
    async (keys: string[], keep: string | null): Promise<void> => {
      const seq = ++closeSeq.current
      const checked = new Map(keys.map(key => [key, statesRef.current[key]?.terminalId ?? null]))
      const targets = keys
        .map((key) => statesRef.current[key])
        .filter((state): state is TerminalViewState => !!state?.terminalId && state.phase !== 'exited' && state.phase !== 'error')
      if (targets.length === 0) {
        commitClose({ checked, keep })
        return
      }
      const ids = new Set(targets.map((state) => state.terminalId as string))
      const knownIdle = targets.every((state) => !state.status && childProcsRef.current[state.terminalId as string] === null)
      const liveJob = useTerminalJobs.getState().jobs.some((job) => ids.has(job.terminalId) && isLiveAgentJob(job))
      if (knownIdle && !liveJob) {
        commitClose({ checked, keep })
        return
      }
      const [lists] = await Promise.all([
        Promise.all(targets.map((state) => window.yan.terminal.processes(state.terminalId as string).catch(() => NO_PROCESSES))),
        useTerminalJobs.getState().load().catch(() => undefined)
      ])
      if (seq !== closeSeq.current) return
      const jobs = useTerminalJobs.getState().jobs
        .filter((job) => ids.has(job.terminalId) && isLiveAgentJob(job))
        .map((job) => job.command)
      const processes = lists.flatMap((list) => list.processes)
      const more = lists.reduce((sum, list) => sum + (list.more ?? 0), 0)
      const unknown = lists.some((list, index) => !list.ok && commandRunning(targets[index]))
      if (processes.length === 0 && more === 0 && !unknown && jobs.length === 0) {
        commitClose({ checked, keep })
        return
      }
      setClosing({ checked, keep, processes, more, jobs })
    },
    [commitClose]
  )

  const closeTab = useCallback((key: string): void => void requestClose([key], null), [requestClose])

  const closeOthers = useCallback(
    (key: string): void => void requestClose(tabs.filter((tab) => tab.key !== key).map((tab) => tab.key), key),
    [requestClose, tabs]
  )

  const terminalCwd = useCallback((key: string): string => statesRef.current[key]?.cwd || ownerRef.current.cwd, [])

  const resolveFileLink = useCallback(
    (key: string, link: TerminalFileLink): Promise<string | null> => {
      const abs = resolveTerminalPath(terminalCwd(key), link.path)
      if (!abs) return Promise.resolve(null)
      const root = ownerRef.current.cwd || undefined
      const cacheKey = `${root ?? ''}\u0000${abs}`
      const cache = linkCache.current
      const now = Date.now()
      const hit = cache.get(cacheKey)
      if (hit && now - hit.at < LINK_CACHE_MS) return hit.abs
      const pending = window.yan
        .statPreview(abs, root)
        .then((result) => (result.ok && result.abs ? result.abs : null))
        .catch(() => null)
      if (cache.size >= LINK_CACHE_MAX) cache.clear()
      cache.set(cacheKey, { at: now, abs: pending })
      return pending
    },
    [terminalCwd]
  )

  const checkFile = useCallback(
    async (key: string, link: TerminalFileLink): Promise<boolean> => !!(await resolveFileLink(key, link)),
    [resolveFileLink]
  )

  const openLink = useCallback(
    (key: string, link: TerminalLinkMatch): void => {
      if (link.kind === 'url') {
        void useStore.getState().openLink(link.url)
        return
      }
      const ownerKey = ownerRef.current.key
      void resolveFileLink(key, link).then((abs) => {
        if (!abs || ownerRef.current.key !== ownerKey) return
        showPreview(ownerKey, abs, link.line ? { preview: true, line: link.line } : { preview: true })
      })
    },
    [resolveFileLink]
  )

  const addSelection = useCallback(
    (key: string): void => {
      const selection = handles.current.get(key)?.selection() ?? ''
      const label = labelsRef.current.get(key) || text.tabTitle
      const cwd = terminalCwd(key)
      const same = cwd.replace(/[\\/]+$/, '').toLowerCase() === ownerRef.current.cwd.replace(/[\\/]+$/, '').toLowerCase()
      const block = terminalSelectionBlock(selection, text.selectionSource(label, same ? '' : cwd))
      if (block) useStore.getState().insertIntoComposer(block)
    },
    [terminalCwd, text]
  )

  const openFind = useCallback((key: string | null): void => {
    setFindQuery('')
    setFindNone(false)
    setFindMatch(null)
    setFindOpen(true)
    if (key) handles.current.get(key)?.resetFind()
  }, [])

  useEffect(() => {
    if (!active) return
    const handle = handles.current.get(active)
    const previous = findQuery
    clearTimeout(findTimer.current)
    setFindOpen(false)
    setFindQuery('')
    setFindNone(false)
    setFindMatch(null)
    if (previous) handle?.resetFind()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const activePhase = activeState?.phase
  useEffect(() => {
    if (activePhase === 'exited' || activePhase === 'error') setFindOpen(false)
  }, [activePhase])

  const runFind = useCallback(
    (query: string, direction: TerminalFindDirection, reset: boolean): void => {
      clearTimeout(findTimer.current)
      const handle = active ? handles.current.get(active) : undefined
      if (!query) {
        handle?.resetFind()
        setFindNone(false)
        setFindMatch(null)
        return
      }
      const progress = handle?.find(query, direction, reset) ?? null
      setFindNone(progress === null)
      setFindMatch(progress)
    },
    [active]
  )

  const runFindLater = useCallback(
    (query: string): void => {
      clearTimeout(findTimer.current)
      findTimer.current = setTimeout(() => runFind(query, 'previous', true), FIND_DELAY)
    },
    [runFind]
  )

  const closeFind = useCallback((): void => {
    clearTimeout(findTimer.current)
    setFindOpen(false)
    if (active) handles.current.get(active)?.focus()
    setFindNone(false)
    setFindMatch(null)
  }, [active])

  const openBodyMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      event.preventDefault()
      if (!active) return
      const box = bodyRef.current?.getBoundingClientRect()
      const selection = handles.current.get(active)?.selection() ?? ''
      setMenu({ x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0), selection })
    },
    [active]
  )

  const runMenu = useCallback(
    (key: string): void => {
      const handle = active ? handles.current.get(active) : undefined
      if (!handle) return
      if (key === 'copy') handle.copySelection()
      else if (key === 'paste') {
        void navigator.clipboard
          .readText()
          .then((value) => {
            if (value) handle.paste(value)
          })
          .catch(() => undefined)
      } else if (key === 'add-to-chat') {
        if (active) addSelection(active)
        return
      } else if (key === 'select-all') handle.selectAll()
      else if (key === 'clear') handle.clear()
      handle.focus()
    },
    [active, addSelection]
  )

  const pick = (key: string): void => {
    setMenu(null)
    runMenu(key)
  }

  const inactive = !owner.active || phase === 'inactive'
  const unavailable = phase === 'unavailable'
  const loadFailed = phase === 'error'
  const starting = phase === 'loading' && tabs.length === 0
  const failed = activeState?.phase === 'error'
  const busy = activeState?.phase === 'starting' || activeState?.phase === 'connecting'
  const exited = activeState?.phase === 'exited'

  const title = activeState?.title || ''
  const cwd = activeState?.cwd || owner.cwd
  const activeTerminal = activeState?.terminalId ?? null
  const activeChild = activeTerminal && activeState?.phase === 'ready' && !activeState.status ? childProcs[activeTerminal] : undefined
  const badge = statusOf(activeState) ?? (typeof activeChild === 'string' ? { key: 'term.running' as const, tone: 'accent' as BadgeTone } : null)
  const activeJob = activeTerminal ? paneJobs.get(activeTerminal) : undefined
  // 有进度、在等人或已出错时，程序自己报的状态更有用
  const plainRun = !badge || (badge.key === 'term.running' && badge.progress === undefined)
  const chrome = usePaneChrome()
  const paneChromeRef = useRef(chrome)
  paneChromeRef.current = chrome
  const barTitle = <span className="term-pane-title" title={cwd || title}>{title || cwd || text.tabTitle}</span>
  const barActions = <TerminalViewMenu view={view} text={text} onChange={(patch) => terminalViewStore().update(patch)} />
  const barStatus = (
    <>
      {awaitingConfirm ? (
        <Badge tone="ask" className="term-pane-badge" data-testid="terminal-needs-confirm">
          {text.needsConfirm}
        </Badge>
      ) : null}
      {active && agentOn(active) ? (
        <Badge tone="accent" className="term-pane-badge" data-testid="terminal-agent-active">
          {text.agentActive}
        </Badge>
      ) : activeJob && plainRun ? (
        <AgentJobBadge startedAt={activeJob.startedAt} text={text} />
      ) : badge ? (
        <Badge tone={badge.tone} className="term-pane-badge">
          {t(badge.key)}
          {badge.progress === undefined ? '' : ` ${badge.progress}%`}
        </Badge>
      ) : null}
      {exited ? (
        <span className="term-pane-exited" data-testid="terminal-exited" data-tone={activeState?.exitCode ? 'fail' : undefined}>
          {t('term.exited', { code: activeState?.exitCode === null || activeState?.exitCode === undefined ? '—' : String(activeState.exitCode) })}
        </span>
      ) : null}
    </>
  )

  const tabNames = terminalTabNames(
    tabs.map((tab) => {
      const state = states[tab.key]
      const terminalId = state?.terminalId
      const child = terminalId && state?.phase === 'ready' && !state.status ? childProcs[terminalId] : null
      return { command: (terminalId && paneJobs.get(terminalId)?.command) || child || (state?.status?.state === 'working' ? state.status.title ?? '' : ''), cwd: state?.cwd || '', title: state?.title || '' }
    }),
    text.tabNumber,
    text.tabTitle
  )
  const items: TerminalTabItem[] = tabs.map((tab, index) => {
    const state = states[tab.key]
    const terminalId = state?.terminalId
    const command = terminalId ? paneJobs.get(terminalId)?.command : undefined
    const hasJob = command !== undefined
    const child = terminalId && state?.phase === 'ready' && !state.status ? childProcs[terminalId] : null
    return {
      key: tab.key,
      label: tabNames[index] ?? text.tabTitle,
      detail: [command, state?.title, state?.cwd].filter(Boolean).join('\n'),
      busy: state?.phase !== 'exited' && (state?.status?.state === 'working' || hasJob || typeof child === 'string'),
      exited: state?.phase === 'exited',
      agent: agentOn(tab.key),
      agentOwned: hasJob || (!!terminalId && agentSeen.has(terminalId))
    }
  })
  labelsRef.current = new Map(items.map((item) => [item.key, item.label]))

  const detach = chrome?.detach
  const dragOut =
    detach && !only
      ? (key: string, start: DragStart): void => {
          const id = statesRef.current[key]?.terminalId
          if (!id) return
          const label = labelsRef.current.get(key) || text.tabTitle
          detach(start, terminalTabSurface(id, label), label)
        }
      : undefined
  const canAdd = canAddTerminalTab(tabs.length) && !inactive && !unavailable && !loadFailed
  // 右栏里每个终端直接是一个右栏标签，面板里不再画第二排
  usePaneSubTabs(
    chrome && items.length && !inactive && !unavailable && !loadFailed
      ? {
          items: items.map((item) => ({ id: item.key, label: item.label, detail: item.detail || item.label, busy: item.busy || !!item.agent })),
          active,
          actions: {
            select: selectTab,
            close: closeTab,
            ...(only ? {} : { closeOthers }),
            ...(canAdd && !only ? { create: newTab } : {}),
            ...(dragOut ? { dragOut } : {})
          }
        }
      : null
  )
  const strip =
    tabs.length > 0 && !chrome ? (
      <TerminalTabStrip
        tabs={items}
        active={active}
        bell={bell}
        canAdd={canAdd}
        inline={!!chrome}
        text={text}
        onSelect={selectTab}
        onClose={closeTab}
        onCloseOthers={closeOthers}
        onNew={only ? undefined : newTab}
        onDragOut={dragOut}
      />
    ) : null

  return (
    <div className="term-pane" data-phase={activeState?.phase ?? (inactive ? 'inactive' : 'idle')} data-visible={visible ? '1' : '0'} data-testid="terminal-pane">
      {chrome ? (
        <>
          {strip || badge || exited || awaitingConfirm || activeJob || (active && agentOn(active)) ? (
            <PaneTitle>
              <span className="term-pane-chrome-title">
                {strip}
                {barStatus}
              </span>
            </PaneTitle>
          ) : null}
          <PaneTools>{barActions}</PaneTools>
        </>
      ) : (
        <PaneHeader
          size="sm"
          className="term-pane-bar"
          icon={<SquareTerminal size={14} aria-hidden />}
          title={barTitle}
          actions={barActions}
        >
          {barStatus}
        </PaneHeader>
      )}

      {chrome ? null : strip}

      <div className="term-pane-body" ref={bodyRef}>
        <div className="term-pane-hosts">
          {tabs.map((tab) => (
            <TerminalHost
              key={tab.key}
              registerHandle={registerHandle}
              tabKey={tab.key}
              adopt={tab.adopt}
              owner={owner}
              visible={visible && !inactive && !unavailable && !loadFailed}
              active={tab.key === active}
              view={view}
              text={runtimeText}
              onState={handleState}
              onBell={handleBell}
              onFindRequest={openFind}
              onContextMenu={openBodyMenu}
              linkHint={text.linkHint(mac)}
              onLink={openLink}
              checkFile={checkFile}
              onAddSelection={addSelection}
            />
          ))}
        </div>

        {starting ? (
          <div className="term-pane-cover" data-testid="terminal-busy">
            <Notice compact loading>{text.connecting}</Notice>
          </div>
        ) : null}

        {inactive ? (
          <div className="term-pane-cover">
            <EmptyState size="sm" title={text.activateFirst} data-testid="terminal-inactive" />
          </div>
        ) : null}

        {unavailable ? (
          <div className="term-pane-cover" data-testid="terminal-unavailable">
            <EmptyState
              size="sm"
              title={t('term.unavailable')}
              action={
                <Button size="sm" icon={<RefreshCw size={14} strokeWidth={1.75} />} onPress={retry} data-testid="terminal-retry">
                  {t('term.retry')}
                </Button>
              }
            />
            {paneError ? <Notice tone="fail" compact className="term-pane-error" data-testid="terminal-error">{paneError}</Notice> : null}
          </div>
        ) : null}

        {loadFailed ? (
          <div className="term-pane-cover">
            <EmptyState
              size="sm"
              title={paneError || text.listFailed}
              data-testid="terminal-failed"
              action={
                <Button size="sm" icon={<RefreshCw size={14} strokeWidth={1.75} />} onPress={retry} data-testid="terminal-retry">
                  {text.reload}
                </Button>
              }
            />
          </div>
        ) : null}

        {!inactive && failed ? (
          <div className="term-pane-cover">
            <EmptyState
              size="sm"
              title={activeState?.notice || text.startFailed}
              data-testid="terminal-failed"
              action={
                <Button
                  size="sm"
                  icon={<RefreshCw size={14} strokeWidth={1.75} />}
                  onPress={() => {
                    if (active) void handles.current.get(active)?.session()?.retry()
                  }}
                  data-testid="terminal-retry"
                >
                  {t('term.retry')}
                </Button>
              }
            />
          </div>
        ) : null}

        {!inactive && !unavailable && !loadFailed && !failed && busy ? (
          <div className="term-pane-cover" data-testid="terminal-busy">
            <Notice compact loading>{activeState?.phase === 'starting' ? text.starting : text.connecting}</Notice>
          </div>
        ) : null}

        {!only && !inactive && !unavailable && !loadFailed && !failed && tabs.length === 0 ? (
          <div className="term-pane-cover">
            <EmptyState
              size="sm"
              title={t('term.none')}
              data-testid="terminal-empty"
              action={
                <Button size="sm" icon={<Plus size={14} strokeWidth={1.75} />} onPress={newTab} data-testid="terminal-new-empty">
                  {t('term.new')}
                </Button>
              }
            />
          </div>
        ) : null}

        {!inactive && !failed && activeState?.notice ? (
          <Notice tone="fail" compact className="term-pane-note" data-testid="terminal-notice">
            {activeState.notice}
          </Notice>
        ) : null}

        {findOpen && !inactive ? (
          <TerminalFindBar
            query={findQuery}
            noResults={findNone}
            matchIndex={findMatch ? findMatch.index - 1 : null}
            matchCount={findMatch?.total ?? null}
            text={text}
            onQuery={(query) => {
              setFindQuery(query)
              runFindLater(query)
            }}
            onStep={(direction) => runFind(findQuery, direction, false)}
            onClose={closeFind}
          />
        ) : null}

        {menu ? (
          <>
            <span className="term-menu-anchor" ref={menuAnchor} style={{ left: menu.x, top: menu.y }} aria-hidden />
            <Menu
              open
              onOpenChange={(open) => {
                if (!open) setMenu(null)
              }}
            >
              <MenuPopup anchor={menuAnchor} align="start" sideOffset={0} aria-label={text.terminalMenu} testId="terminal-menu">
                <MenuItem id="copy" disabled={!menu.selection} onClick={() => pick('copy')}>
                  {text.copy}
                </MenuItem>
                <MenuItem id="paste" onClick={() => pick('paste')}>
                  {text.paste}
                </MenuItem>
                <MenuItem
                  id="add-to-chat"
                  disabled={!menu.selection}
                  shortcut={<KbdGroup keys={mac ? ['Cmd', 'Shift', 'L'] : ['Ctrl', 'Shift', 'L']} />}
                  data-testid="terminal-menu-add-to-chat"
                  onClick={() => pick('add-to-chat')}
                >
                  {text.addToChat}
                </MenuItem>
                <MenuSeparator />
                <MenuItem id="select-all" onClick={() => pick('select-all')}>
                  {text.selectAll}
                </MenuItem>
                <MenuSeparator />
                <MenuItem id="clear" onClick={() => pick('clear')}>
                  {text.clear}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </>
        ) : null}
      </div>

      <ConfirmDialog
        isOpen={!!closing}
        onOpenChange={(open) => {
          if (!open) setClosing(null)
        }}
        title={text.closeConfirmTitle}
        description={closing && (closing.processes.length > 0 || closing.more > 0) ? text.closeConfirmList : closing && closing.jobs.length > 0 ? text.closeConfirmJobs : text.closeConfirmUnknown}
        cancelLabel={text.cancel}
        confirmLabel={text.closeConfirmAction}
        tone="danger"
        onConfirm={() => {
          if (closing) commitClose(closing)
        }}
        cancelTestId="terminal-close-cancel"
        confirmTestId="terminal-close-confirm"
        data-testid="terminal-close-dialog"
      >
        {closing && closing.jobs.length > 0 ? (
          <ul className="term-close-list" data-testid="terminal-close-jobs">
            {closing.jobs.map((command, index) => (
              <li key={index} className="term-close-item">
                <MiddleTruncate className="term-close-command" value={command} />
              </li>
            ))}
          </ul>
        ) : null}
        {closing && closing.processes.length > 0 ? (
          <ul className="term-close-list" data-testid="terminal-close-processes">
            {closing.processes.map((process) => (
              <li key={process.pid} className="term-close-item">
                <span className="ui-num">{process.name}</span>
                <span className="ui-meta-num">{process.pid}</span>
              </li>
            ))}
            {closing.more > 0 ? <li className="term-close-item ui-meta-num">{text.closeConfirmMore(closing.more)}</li> : null}
          </ul>
        ) : null}
      </ConfirmDialog>
    </div>
  )
}

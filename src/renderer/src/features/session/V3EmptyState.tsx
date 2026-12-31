import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type JSX, type RefObject } from 'react'
import { ChevronDown, Eye, Folder, GitBranch } from '../../ui/icons'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { useRunsV3 } from '../../state/runs-v3'
import { useUiV3 } from '../../state/ui-v3'
import type { RunSnapshot } from '../../../../shared/runs'
import type { Attachment, ProjectRecord } from '../../../../shared/ipc'
import type { GitRepoState } from '../../../../shared/git'
import { composerDraftForView, composerDraftKey, createdSessionVisible } from '../../state/composer-recovery'
import { loadDraft, restoreDraft, saveDraft } from '../composer/draft-store'
import { BareButton, Button, ListRow, MiniBars } from '../../ui'
import { ProjectFavicon } from '../../t3/components/ProjectFavicon'
import { compactNumber, useUsageStats } from '../usage/UsageOverview'
import { NewSessionPicker } from '../sidebar/NewSessionPicker'
import { BranchPicker } from '../changes/BranchPicker'
import { importSessionBundles } from '../sidebar/session-import'
import { isSessionBundleDrag } from '../composer/session-bundle-drag'
import { WorktreeToggle } from '../composer/WorktreeToggle'
import { shortProject } from '../sidebar/sidebar-model'
import { knownRepo, rememberRepo } from '../workbench/repo-memory'
import { asciiBackgroundEnabled } from '../ambient/ascii-field-model'
import { homeBackgroundMode, useHomeBackground } from '../ambient/home-background'
import { useTweenedNumber } from '../settings/root/use-tweened-number'
import { useSessionWatch } from '../../state/session-watch'
import { watchText } from '../watch/watch-text'
import { hasOtherRunningSession } from './home-running'
import { HomeExamples } from './HomeExamples'
import './v3-empty-state.css'

const RECENT_DAYS = 14

interface HomeText {
  project: string
  allProjects: string
  titleBefore: string
  titleAfter: string
  running: string
  enableWorktree: string
  titleBare: string
  titleTight: boolean
  usage: string
  recentTokens: string
  meta: (sessions: string, days: string) => string
  dropImport: string
}

const HOME_TEXT: Record<'zh-CN' | 'en-US', HomeText> = {
  'zh-CN': { project: '项目', allProjects: '选择项目', titleBefore: '在', titleAfter: '里做什么？', running: '此文件夹已有会话在运行', enableWorktree: '开启工作树', titleBare: '今天做什么？', titleTight: true, usage: '本机用量', recentTokens: '近 14 天', meta: (sessions, days) => `${sessions} 个会话 · 活跃 ${days} 天`, dropImport: '松开即可导入会话包' },
  'en-US': { project: 'Project', allProjects: 'Choose a project', titleBefore: 'What should we build in ', titleAfter: '?', running: 'Another session is running in this folder', enableWorktree: 'Enable worktree', titleBare: 'What should we build?', titleTight: false, usage: 'Usage on this device', recentTokens: 'last 14 days', meta: (sessions, days) => `${sessions} sessions · ${days} active days`, dropImport: 'Drop to import a session bundle' }
}

const normPath = (path: string): string => path.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()

function worktreeHome(cwd: string | undefined): string | undefined {
  const at = cwd ? cwd.replace(/\\/g, '/').lastIndexOf('-worktrees/') : -1
  return cwd && at > 0 ? cwd.slice(0, at) : undefined
}

interface WaitingText {
  waiting: string
  question: string
  permission: string
}

const WAITING_TEXT: Record<'zh-CN' | 'en-US', WaitingText> = {
  'zh-CN': { waiting: '等待输入', question: '问了一个问题', permission: '需要授权' },
  'en-US': { waiting: 'Waiting for you', question: 'Asked a question', permission: 'Needs permission' }
}

let homeSeen = false

function homeCwd(s: ReturnType<typeof useStore.getState>): string {
  const runner = s.peekedSessionId ? undefined : s.runners.find((item) => (item.runId ?? item.id) === s.activeRunnerId)
  if (runner?.isolationBranch) return (runner.projectId ? s.settings?.projects.find((project) => project.id === runner.projectId)?.cwd : undefined) ?? worktreeHome(runner.cwd) ?? s.settings?.cwd ?? ''
  return s.session?.cwd ?? s.settings?.cwd ?? ''
}

function awaitingRuns(runs: readonly RunSnapshot[]): RunSnapshot[] {
  const latest = new Map<string, RunSnapshot>()
  for (const run of runs) {
    if (run.kind !== 'session' || run.phase.kind !== 'needs-you') continue
    const key = run.sessionId || run.runId
    const seen = latest.get(key)
    if (!seen || run.startedAt > seen.startedAt) latest.set(key, run)
  }
  return [...latest.values()].sort((a, b) => b.startedAt - a.startedAt)
}

function carryDraft(fromKey: string, carried: { text: string; attachments: Attachment[] }): void {
  if (!carried.text && carried.attachments.length === 0) return
  const state = useStore.getState()
  const toKey = composerDraftKey(state)
  if (!toKey || toKey === fromKey) return
  const target = restoreDraft(state.sessionRuntimes[toKey], loadDraft(toKey))
  const text = [target.text, carried.text].filter(Boolean).join('\n')
  const known = new Set(target.attachments.map((item) => item.id))
  saveDraft(toKey, { text, attachments: [...target.attachments, ...carried.attachments.filter((item) => !known.has(item.id))] })
  state.setSessionDraft(text, toKey)
  state.addAttachments(carried.attachments)
  if (carried.text) useStore.setState({ editorInject: { text, mode: 'replace' } })
  if (fromKey) {
    saveDraft(fromKey, { text: '', attachments: [] })
    state.setSessionDraft('', fromKey)
  }
}

interface HomeProject {
  cwd: string
  current: ProjectRecord | null
  name: string
}

function useHomeProject(): HomeProject {
  const projects = useStore((s) => s.settings?.projects)
  const projectNames = useStore((s) => s.settings?.projectNames)
  const cwd = useStore(homeCwd)
  return useMemo(() => {
    const current = cwd ? (projects ?? []).find((project) => !project.archived && normPath(project.cwd) === normPath(cwd)) ?? null : null
    const name = current ? current.name || projectNames?.[current.cwd] || shortProject(current.cwd) : cwd ? projectNames?.[cwd] || shortProject(cwd) : ''
    return { cwd, current, name }
  }, [projects, projectNames, cwd])
}

function useHomeBranch(cwd: string, refresh: number): string | null {
  const [held, setHeld] = useState<{ cwd: string; repo: GitRepoState | null | undefined }>(() => ({ cwd, repo: cwd ? knownRepo(cwd) : null }))
  useEffect(() => {
    const git = window.yan?.git
    if (!cwd || !git) return undefined
    let alive = true
    git
      .state(cwd)
      .then((st) => {
        if (st.error && !st.repo) return
        rememberRepo(cwd, st.repo ?? null)
        if (alive) setHeld({ cwd, repo: st.repo ?? null })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [cwd, refresh])
  const repo = held.cwd === cwd ? held.repo : cwd ? knownRepo(cwd) : null
  return repo && !repo.detached ? repo.branch : null
}

interface ProjectRowProps {
  text: HomeText
  fresh: boolean
  home: HomeProject
  pickerOpen: boolean
  setPickerOpen: (open: boolean) => void
}

function ProjectRow({ text, fresh, home, pickerOpen, setPickerOpen }: ProjectRowProps): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [branchOpen, setBranchOpen] = useState(false)
  const [branchTick, setBranchTick] = useState(0)
  const branchRef = useRef<HTMLButtonElement | null>(null)
  const branch = useHomeBranch(home.cwd, branchTick)
  const refreshBranch = useCallback(() => setBranchTick((n) => n + 1), [])
  useEffect(() => {
    window.addEventListener('focus', refreshBranch)
    return () => window.removeEventListener('focus', refreshBranch)
  }, [refreshBranch])
  const { current, name } = home
  const t = useT()
  const { lang } = useI18n()

  const start = async (project: ProjectRecord): Promise<void> => {
    if (busy || project.id === current?.id) return
    setBusy(true)
    try {
      const before = useStore.getState()
      const fromKey = composerDraftKey(before)
      const carried = { text: composerDraftForView(before, fromKey).text, attachments: before.attachments }
      const created = await useStore.getState().newSession({ cwd: project.cwd, projectId: project.id, scope: 'project' })
      if (createdSessionVisible(useStore.getState(), created)) {
        carryDraft(fromKey, carried)
        await useStore.getState().refreshSessions()
      }
    } catch {
      // newSession reports its own failure; the row stays on the old project.
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="v3-home-row" data-landscape-floor="" data-enter={fresh ? '' : undefined} data-testid="v3-home-projects">
      <Button
        variant="ghost"
        size="sm"
        className="v3-home-project-btn"
        icon={current ? <ProjectFavicon project={{ projectId: current.id, displayName: name }} /> : <Folder size={14} aria-hidden />}
        isDisabled={busy}
        aria-label={`${text.project} · ${name || text.allProjects}`}
        aria-haspopup="dialog"
        title={home.cwd || undefined}
        onPress={() => setPickerOpen(true)}
        data-testid="v3-home-pick-folder"
      >
        <span className="v3-home-project-name" data-testid="v3-home-project">{name || text.allProjects}</span>
        <ChevronDown size={12} className="v3-home-project-caret" aria-hidden />
      </Button>
      {branch ? (
        <Button
          ref={branchRef}
          variant="ghost"
          size="sm"
          className="v3-home-branch"
          icon={<GitBranch size={14} aria-hidden />}
          trailingIcon={<ChevronDown size={12} className="v3-home-project-caret" aria-hidden />}
          aria-label={t('gitflow.branch.trigger', { branch })}
          aria-haspopup="dialog"
          aria-expanded={branchOpen}
          title={branch}
          onPress={() => setBranchOpen((open) => !open)}
          data-testid="v3-home-branch"
        >
          <span className="v3-home-branch-name">{branch}</span>
        </Button>
      ) : null}
      {branch && home.cwd ? <BranchPicker cwd={home.cwd} triggerRef={branchRef} isOpen={branchOpen} onOpenChange={setBranchOpen} onChanged={refreshBranch} /> : null}
      <WorktreeToggle />
      <Button
        variant="ghost"
        size="sm"
        className="v3-home-join"
        icon={<Eye size={14} aria-hidden />}
        title={watchText(lang).homeJoinTip}
        onPress={() => useSessionWatch.getState().openJoin()}
        data-testid="v3-home-join-watch"
      >
        {watchText(lang).homeJoin}
      </Button>
      <NewSessionPicker open={pickerOpen} onOpenChange={setPickerOpen} onProject={(project) => void start(project)} />
    </div>
  )
}

interface HomeTitleProps {
  text: HomeText
  name: string
  bars: boolean
  fresh: boolean
  showUsage: boolean
  onPickProject: () => void
}

/** 字号下限 = --t-title / --t-display（20/32），再窄才省略 */
const HOME_TITLE_MIN_FIT = 0.625

// 标题长短随项目名变，按实际可用宽度把字号整体缩到单行放下
function useSingleLineFit(ref: RefObject<HTMLElement | null>, text: string): void {
  useLayoutEffect(() => {
    const el = ref.current
    const box = el?.parentElement
    if (!el || !box) return
    const fit = (): void => {
      el.style.removeProperty('--home-title-fit')
      const natural = el.scrollWidth
      const room = el.clientWidth
      if (natural <= room + 0.5 || natural === 0) return
      el.style.setProperty('--home-title-fit', String(Math.max(HOME_TITLE_MIN_FIT, Math.floor(((room - 1) / natural) * 1000) / 1000)))
    }
    fit()
    let live = true
    void document.fonts?.ready.then(() => { if (live) fit() })
    const observer = new ResizeObserver(fit)
    observer.observe(box)
    return () => {
      live = false
      observer.disconnect()
    }
  }, [ref, text])
}

function HomeTitle({ text, name, bars, fresh, showUsage, onPickProject }: HomeTitleProps): JSX.Element {
  const running = useStore((s) => !s.peekedSessionId && hasOtherRunningSession(s.session?.cwd ?? s.settings?.cwd ?? '', s.runners, s.activeRunnerId) ? s.activeRunnerId : null)
  const titleRef = useRef<HTMLHeadingElement | null>(null)
  useSingleLineFit(titleRef, name ? `${text.titleBefore}${name}${text.titleAfter}` : text.titleBare)
  const stats = useUsageStats('all', showUsage)
  const recent = stats?.heat.slice(-RECENT_DAYS) ?? []
  const values = Array.from({ length: RECENT_DAYS }, (_, i) => recent[i - (RECENT_DAYS - recent.length)]?.tokens ?? 0)
  const total = values.reduce((sum, value) => sum + value, 0)
  const tweened = useTweenedNumber(fresh ? total : 0)
  return (
    <section className="v3-home-sky" data-landscape-sky="" data-enter={fresh ? '' : undefined} aria-busy={!stats || undefined}>
      <h1 ref={titleRef} className="v3-home-title" data-tight={text.titleTight || undefined} data-testid="v3-home-title">
        {name ? (
          <>
            {text.titleBefore}
            <BareButton className="v3-home-title-name" aria-label={`${text.project} · ${name}`} aria-haspopup="dialog" onPress={onPickProject} data-testid="v3-home-title-project">
              {name}
            </BareButton>
            {text.titleAfter}
          </>
        ) : (
          text.titleBare
        )}
      </h1>
      {running ? <WorktreeToggle key={running} hint={{ message: text.running, action: text.enableWorktree }} /> : null}
      {showUsage ? <BareButton className="v3-home-usage" aria-label={text.usage} onPress={() => useUiV3.getState().navigate({ name: 'usage' })} data-testid="usage-strip">
        {bars ? <MiniBars className="v3-home-usage-bars" values={values} slots={RECENT_DAYS} stretch /> : null}
        <span className="v3-home-usage-label" title={stats ? text.meta(stats.sessions.toLocaleString(), String(stats.activeDays)) : undefined}>
          <span className="v3-home-usage-num">{stats ? compactNumber(Math.round(fresh ? tweened : total)) : '—'}</span>
          {` · ${text.recentTokens}`}
        </span>
      </BareButton> : null}
    </section>
  )
}

export function V3EmptyState(): JSX.Element {
  const { lang } = useI18n()
  const t = useT()
  const home = HOME_TEXT[lang === 'en-US' ? 'en-US' : 'zh-CN']
  const waiting = WAITING_TEXT[lang === 'en-US' ? 'en-US' : 'zh-CN']
  const runs = useRunsV3((s) => s.runs)
  const sessions = useStore((s) => s.sessions)
  const neverUsed = sessions.length === 0
  const titles = useStore((s) => s.titles)
  const manualTitles = useStore((s) => s.manualTitles)
  const settings = useStore((s) => s.settings)
  const background = useHomeBackground()
  const landscape = homeBackgroundMode(background, asciiBackgroundEnabled(settings)) === 'ascii'
  const awaiting = useMemo(() => awaitingRuns(runs), [runs])
  const project = useHomeProject()
  const [fresh] = useState(() => !homeSeen)
  const [dropping, setDropping] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)

  useEffect(() => {
    homeSeen = true
  }, [])

  const titleOf = (run: RunSnapshot): string => {
    const known = manualTitles[run.sessionId] ?? titles[run.sessionId] ?? sessions.find((item) => item.id === run.sessionId)?.title
    return known || run.title || t('rail.untitled')
  }

  const onDragOver = (event: DragEvent<HTMLElement>): void => {
    if (!isSessionBundleDrag(event.dataTransfer)) {
      setDropping(false)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    setDropping(true)
  }
  const onDragLeave = (event: DragEvent<HTMLElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
  }
  const onDrop = (event: DragEvent<HTMLElement>): void => {
    setDropping(false)
    const paths = [...event.dataTransfer.files]
      .filter((file) => /\.json$/i.test(file.name))
      .map((file) => window.yan.pathForFile(file))
      .filter(Boolean)
    if (!paths.length) return
    event.preventDefault()
    event.stopPropagation()
    void importSessionBundles(t, paths, homeCwd(useStore.getState()) || undefined)
  }

  const openAwaiting = (run: RunSnapshot): void => {
    if (!run.sessionPath) return
    void useStore.getState().switchSession(run.sessionPath)
  }

  return (
    <div className="v3-empty v3-empty-page" data-testid="v3-empty" data-dropping={dropping || undefined} data-bundle-drop onDragEnterCapture={onDragOver} onDragOverCapture={onDragOver} onDragLeaveCapture={onDragLeave} onDropCapture={onDrop}>
      {dropping ? <div className="v3-empty-drop" role="status" data-testid="v3-empty-drop">{home.dropImport}</div> : null}
      <div className="v3-home-gap" data-edge="top" aria-hidden="true" />
      <HomeTitle text={home} name={project.name} bars={!landscape} fresh={fresh} showUsage={!neverUsed} onPickProject={() => setPickerOpen(true)} />
      <div className="v3-home-gap" aria-hidden="true" />
      {neverUsed ? <HomeExamples lang={lang === 'en-US' ? 'en-US' : 'zh-CN'} fresh={fresh} /> : null}
      {awaiting.length > 0 ? (
        <section className="v3-empty-waiting" data-landscape-floor="" aria-label={waiting.waiting} data-testid="v3-empty-waiting">
          <h2 className="v3-empty-waiting-head">{waiting.waiting}</h2>
          {awaiting.map((run) => (
            <ListRow
              key={run.runId}
              className="v3-empty-waiting-row"
              onClick={() => openAwaiting(run)}
              data-testid="v3-empty-waiting-row"
              trailing={
                <span className="v3-empty-waiting-ask">
                  {run.phase.kind === 'needs-you' && run.phase.request.type === 'danger' ? waiting.permission : waiting.question}
                </span>
              }
            >
              {titleOf(run)}
            </ListRow>
          ))}
        </section>
      ) : null}
      <ProjectRow text={home} fresh={fresh} home={project} pickerOpen={pickerOpen} setPickerOpen={setPickerOpen} />
    </div>
  )
}

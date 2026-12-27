import { uiText } from '../../i18n/ui-text'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from 'react'
import { ChevronDown, CloudDownload, CloudUpload, Eye, FileDiff, FlaskConical, FolderGit2, GitBranch, GitCommitHorizontal, GitMerge, List, RefreshCw } from '../../ui/icons'
import type { GitActionExpected } from '../../../../shared/git-actions'
import type { GitChangePatch, GitChangesScope, GitStatusEntry } from '../../../../shared/git'
import {
  Button,
  DiffStat,
  EmptyState,
  IconButton,
  MiddleTruncate,
  Notice,
  Spinner,
  TextField,
  TreeRow,
  cx
} from '../../ui'
import { Toggle } from '../../ui-coss/toggle'
import { Button as CossButton } from '../../ui-coss/button'
import { ConfirmDialog } from '../../ui-coss/form-dialogs'
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '../../ui-coss/menu'
import { BranchPicker } from './BranchPicker'
import { CommitPanel } from './CommitPanel'
import { GitFailureNotice } from './GitFailureNotice'
import { needsDefaultBranchConfirm, primaryAction, unstagePaths } from './git-flow'
import { useGitAction } from './use-git-action'
import { REASON_KEY } from './git-flow-keys'
import { FileTypeIcon } from '../../ui/FileTypeIcon'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import type { DiffViewMode } from '../diff'
import { serializeLineComment, type CommentLang } from '../preview/code-line-comment'
import { changesText } from './text'
import { PaneTitle, PaneTools, usePaneMenu, type PaneMenuItem } from '../workbench/pane-chrome'
import {
  WORKING_SCOPE,
  commitScope,
  compareLabel,
  isValidSha,
  resolvePatchSource,
  scopeKey,
  scopeToRequest,
  type ChangesScopeKind,
  type ChangesScopeState
} from './changes-scope'
import { ChangesFileDiff } from './ChangesFileDiff'
import { CreatePullRequestButton } from '../github/CreatePullRequest'
import { ChangesBinaryGroup } from './ChangesBinaryGroup'
import { SessionChanges } from './SessionChanges'
import { splitChangePath } from './ChangeEntryLabel'
import { buildFileTree, createLimitedQueue, distinctChangeDirs, flattenFileTree, isCompactPane, isLargeDiff, isLargeFile, sortChangeItems } from './file-list'
import { useChangesFileList } from './use-file-list'
import { useChangesAutoRefresh } from './use-changes-autorefresh'
import { patchLineCounts } from './patch-line-counts'
import { isTestFilePath, readHideTestFiles, writeHideTestFiles } from './test-files'
import {
  patchHash,
  readViewedFiles,
  reconcileViewedFiles,
  viewedPathsOf,
  withFileViewed,
  writeViewedFiles
} from './viewed-files'
import type {
  ChangeItem,
  ChangesAnnotate,
  ChangesGitSource,
  ChangesOwner,
  ChangesPatch,
  ChangesSnapshot,
  GitStateView,
  PatchLoader
} from './types'
import './changes-pane.css'

export interface ChangesPaneProps {
  owner: ChangesOwner
  gitSource?: ChangesGitSource
  loadPatch?: PatchLoader
  lang?: string
  className?: string
  visible?: boolean
}

type YanGitBridge = NonNullable<Window['yan']['git']>

const LAYOUT_KEY = 'inkstone.changes.layout'

function bridge(): YanGitBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.yan?.git
}

function readLayout(): DiffViewMode {
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'split' ? 'split' : 'unified'
  } catch {
    return 'unified'
  }
}

function writeLayout(mode: DiffViewMode): void {
  try {
    localStorage.setItem(LAYOUT_KEY, mode)
  } catch {
    return
  }
}

function defaultGitSource(): ChangesGitSource {
  const source: ChangesGitSource = {
    async state(cwd: string, options?: { fresh?: boolean }): Promise<GitStateView> {
      const git = bridge()
      if (!git) return { repo: null, error: uiText('state.error.gitUnavailable') }
      const res = await git.state(cwd, options?.fresh ? { fresh: true } : undefined)
      return { repo: res.repo, expected: res.expected, error: res.error }
    },
    async untracked(cwd: string): Promise<string[]> {
      const git = bridge()
      if (!git) return []
      return git.untracked(cwd)
    }
  }
  if (bridge()?.changes) {
    source.changes = async (cwd, query): Promise<ChangesSnapshot> => {
      const git = bridge()
      if (!git?.changes) throw new Error(uiText('state.error.gitUnavailable'))
      const res = await git.changes(cwd, { scope: query.scope, patches: query.patches })
      if (!res.ok) throw new Error(res.error ?? uiText('state.error.changesReadFailed'))
      return {
        files: res.files,
        truncated: res.truncated === true,
        head: res.head,
        scopeKind: res.scopeKind ?? query.scope.kind,
        baseRef: res.baseRef ?? null,
        baseSha: res.baseSha ?? null,
        targetSha: res.targetSha ?? null,
        added: res.added ?? null,
        removed: res.removed ?? null,
        pathScope: res.scope ?? null,
        patches: res.patches ?? {}
      }
    }
  }
  return source
}

function defaultLoadPatch(): PatchLoader | undefined {
  if (!bridge()?.diff) return undefined
  return async (cwd, path, request): Promise<ChangesPatch> => {
    const git = bridge()
    if (!git?.diff) throw new Error(uiText('state.error.gitUnavailable'))
    const res = await git.diff({ cwd, path, scope: request?.scope, images: request?.images, contents: request?.contents })
    if (!res.ok) throw new Error(res.error ?? uiText('state.error.diffReadFailed'))
    return { patch: res.patch, truncated: res.truncated, binary: res.binary, image: res.image, contents: res.contents }
  }
}

type ChangeEntry = GitStatusEntry & { added?: number; removed?: number; staged?: boolean; unstaged?: boolean }

function mergeItems(entries: ChangeEntry[], untracked: string[]): ChangeItem[] {
  const map = new Map<string, ChangeItem>()
  for (const entry of entries) {
    if (entry.ignored) continue
    map.set(entry.path, {
      path: entry.path,
      status: `${entry.x}${entry.y}`,
      untracked: entry.untracked,
      origPath: entry.origPath,
      added: entry.added,
      removed: entry.removed,
      ...(typeof entry.staged === 'boolean' ? { staged: entry.staged } : {}),
      ...(typeof entry.unstaged === 'boolean' ? { unstaged: entry.unstaged } : {})
    })
  }
  for (const path of untracked) {
    if (!map.has(path)) map.set(path, { path, status: '??', untracked: true })
  }
  return sortChangeItems([...map.values()])
}

function classifyProblem(error: string, text: ReturnType<typeof changesText>): string {
  if (!error) return text.notRepo
  if (/ENOENT|not found|找不到|未安装|spawn git|command not found|is not recognized|git 不可用/i.test(error)) return text.gitMissing
  return text.gitError(error)
}

interface ListMeta {
  baseRef: string | null
  baseSha: string | null
  targetSha: string | null
  added: number | null
  removed: number | null
  pathScope: string | null
}

const EMPTY_META: ListMeta = { baseRef: null, baseSha: null, targetSha: null, added: null, removed: null, pathScope: null }

type ListOutcome =
  | { ok: true; items: ChangeItem[]; head: string | null; meta: ListMeta; patches: Record<string, GitChangePatch>; truncated?: boolean }
  | { ok: false; error: string }

const SCOPE_KINDS: readonly ChangesScopeKind[] = ['working', 'branch', 'commit']

const SCOPE_ICONS: Record<ChangesScopeKind, typeof FolderGit2> = { working: FolderGit2, branch: GitMerge, commit: GitCommitHorizontal }

interface ChangesSnapshotEntry {
  stateRes: GitStateView
  listRes: ListOutcome
  at?: number
}

const SNAPSHOT_CACHE_MAX = 12
const snapshotCache = new Map<string, ChangesSnapshotEntry>()

function snapshotCacheKey(cwd: string, kind: string): string {
  return `${cwd}|${kind}`
}

function rememberSnapshot(key: string, entry: ChangesSnapshotEntry): void {
  if (!entry.stateRes.repo || !entry.listRes.ok) return
  snapshotCache.delete(key)
  snapshotCache.set(key, { ...entry, at: Date.now() })
  while (snapshotCache.size > SNAPSHOT_CACHE_MAX) {
    const oldest = snapshotCache.keys().next().value
    if (oldest === undefined) break
    snapshotCache.delete(oldest)
  }
}

async function fetchSnapshot(source: ChangesGitSource, cwd: string, request: GitChangesScope | null, fresh = false): Promise<ChangesSnapshotEntry> {
  const listPromise: Promise<ListOutcome> = (async (): Promise<ListOutcome> => {
    try {
      if (source.changes) {
        if (!request) return { ok: true, items: [], head: null, meta: EMPTY_META, patches: {} }
        const snapshot = await source.changes(cwd, { scope: request, patches: true })
        return {
          ok: true,
          items: mergeItems(snapshot.files, []),
          truncated: snapshot.truncated === true,
          head: snapshot.head,
          meta: {
            baseRef: snapshot.baseRef,
            baseSha: snapshot.baseSha,
            targetSha: snapshot.targetSha,
            added: snapshot.added,
            removed: snapshot.removed,
            pathScope: snapshot.pathScope ?? null
          },
          patches: snapshot.patches
        }
      }
      if (source.entries) {
        const entries = await source.entries(cwd)
        return { ok: true, items: mergeItems(entries, []), head: null, meta: EMPTY_META, patches: {} }
      }
      const untracked = await source.untracked(cwd).catch(() => [] as string[])
      return { ok: true, items: mergeItems([], untracked), head: null, meta: EMPTY_META, patches: {} }
    } catch (e: unknown) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })()
  const [stateRes, listRes] = await Promise.all([
    source.state(cwd, fresh ? { fresh: true } : undefined).catch((e: unknown): GitStateView => ({ repo: null, error: e instanceof Error ? e.message : String(e) })),
    listPromise
  ])
  return { stateRes, listRes }
}

function firstTextDiffPath(items: readonly ChangeItem[], patches: Record<string, GitChangePatch>, hideTests: boolean): string | null {
  let fallback: string | null = null
  for (const item of items) {
    if (hideTests && isTestFilePath(item.path)) continue
    const kind = resolvePatchSource(item.path, patches[item.path]).kind
    if (kind !== 'inline' && kind !== 'fetch') continue
    if (isLargeFile(item)) continue
    if ((item.added ?? 1) + (item.removed ?? 1) > 0) return item.path
    fallback ??= item.path
  }
  return fallback
}

function onlyFirst(path: string | null): Set<string> {
  return new Set(path ? [path] : [])
}

export function ChangesPane({ owner, gitSource, loadPatch, lang, className, visible = true }: ChangesPaneProps): ReactElement {
  const { lang: uiLang, t } = useI18n()
  const resolvedLang = lang ?? uiLang
  const text = useMemo(() => changesText(resolvedLang), [resolvedLang])
  const source = useMemo(() => gitSource ?? defaultGitSource(), [gitSource])
  const loader = useMemo(() => loadPatch ?? defaultLoadPatch(), [loadPatch])
  const ownerKey = owner.key
  const cwd = owner.cwd
  const generation = owner.generation ?? 0
  const ownerId = `${ownerKey}\n${cwd}`
  const fileList = useChangesFileList()
  const schedule = useMemo(() => createLimitedQueue(4), [])

  const [tick, setTick] = useState(0)
  const [loading, setLoading] = useState(false)
  const [probed, setProbed] = useState(false)
  const [repo, setRepo] = useState<GitStateView['repo']>(null)
  const [expected, setExpected] = useState<GitActionExpected | undefined>(undefined)
  const [error, setError] = useState('')
  const [listError, setListError] = useState('')
  const [items, setItems] = useState<ChangeItem[]>([])
  const [patches, setPatches] = useState<Record<string, GitChangePatch>>({})
  const [meta, setMeta] = useState<ListMeta>(EMPTY_META)
  const [headSha, setHeadSha] = useState<string | null>(null)
  const [scopeState, setScopeState] = useState<{ ownerId: string; scope: ChangesScopeState }>({
    ownerId,
    scope: WORKING_SCOPE
  })
  const [shaDraft, setShaDraft] = useState('')
  const [shaInvalid, setShaInvalid] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set())
  const [binaryOpen, setBinaryOpen] = useState(false)
  const [activePath, setActivePath] = useState<string | null>(null)
  const [reveal, setReveal] = useState<{ path: string; seq: number } | null>(null)
  const [layout, setLayout] = useState<DiffViewMode>(readLayout)
  const [message, setMessage] = useState('')
  const [truncated, setTruncated] = useState(false)
  const [hasRemote, setHasRemote] = useState(false)
  const [confirm, setConfirm] = useState<'push' | 'publish' | 'commit-push' | null>(null)
  const [branchOpen, setBranchOpen] = useState(false)
  const branchRef = useRef<HTMLButtonElement | null>(null)
  const [hideTests, setHideTests] = useState(readHideTestFiles)
  const [viewed, setViewed] = useState(readViewedFiles)

  const seqRef = useRef(0)
  const freshRef = useRef(false)
  const initRef = useRef('')
  const lastOwnerRef = useRef(ownerId)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const revealAtRef = useRef(0)
  const paneWidthRef = useRef(fileList.paneWidth)
  paneWidthRef.current = fileList.paneWidth
  const unsizedInitRef = useRef(false)
  const hideTestsRef = useRef(hideTests)
  hideTestsRef.current = hideTests

  const scope = scopeState.ownerId === ownerId ? scopeState.scope : WORKING_SCOPE
  const initKey = `${ownerId}|${scopeKey(scope)}|${generation}`
  const scopeKind = scope.kind
  const scopeSha = scope.sha
  const request = useMemo(() => scopeToRequest({ kind: scopeKind, sha: scopeSha }), [scopeKind, scopeSha])

  useEffect(() => {
    setShaDraft(scopeSha)
    setShaInvalid(false)
  }, [ownerId, scopeKind, scopeSha])

  useEffect(() => {
    if (lastOwnerRef.current === ownerId) return
    lastOwnerRef.current = ownerId
    setHeadSha(null)
  }, [ownerId])

  useEffect(() => {
    const seq = ++seqRef.current
    let alive = true
    const cacheKey = gitSource ? null : snapshotCacheKey(cwd, scopeKey({ kind: scopeKind, sha: scopeSha }))
    const apply = (stateRes: GitStateView, listRes: ListOutcome): void => {
      setProbed(true)
      setRepo(stateRes.repo)
      setExpected(stateRes.expected)
      setError(stateRes.error ?? '')
      if (listRes.ok) {
        setListError('')
        setItems(listRes.items)
        setTruncated(listRes.truncated === true)
        setPatches(listRes.patches)
        setMeta(listRes.meta)
        if (initRef.current !== initKey) {
          initRef.current = initKey
          const width = paneWidthRef.current
          unsizedInitRef.current = width <= 0
          setExpanded(
            isLargeDiff(listRes.items) || isCompactPane(width)
              ? onlyFirst(firstTextDiffPath(listRes.items, listRes.patches, hideTestsRef.current))
              : new Set(listRes.items.map((item) => item.path))
          )
          setCollapsedDirs(new Set())
          setBinaryOpen(false)
          setActivePath(null)
        } else {
          setExpanded((prev) => new Set(listRes.items.filter((item) => prev.has(item.path)).map((item) => item.path)))
        }
        if (listRes.head) setHeadSha(listRes.head)
      } else {
        setListError(listRes.error)
        setItems([])
        setPatches({})
      }
    }
    const remembered = cacheKey ? snapshotCache.get(cacheKey) : undefined
    if (remembered && initRef.current !== initKey) {
      apply(remembered.stateRes, remembered.listRes)
    } else {
      setLoading(true)
      setError('')
      setListError('')
    }
    const fresh = freshRef.current
    freshRef.current = false
    void fetchSnapshot(source, cwd, request, fresh)
      .then((entry) => {
        if (!alive || seq !== seqRef.current) return
        if (cacheKey) rememberSnapshot(cacheKey, entry)
        apply(entry.stateRes, entry.listRes)
      })
      .finally(() => {
        if (alive && seq === seqRef.current) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [ownerKey, cwd, generation, tick, source, request])

  const ignoreWhitespace = useStore((state) => state.settings?.diffIgnoreWhitespace === true)
  // 已查看按比较范围与空白设置分开记：同一文件在不同范围的补丁哈希不同，共用一条会互相抹掉
  const viewedRoot = repo?.root
    ? [repo.root, scopeKind === 'working' ? '' : scopeKind === 'commit' ? `commit:${scopeSha}` : scopeKind, ignoreWhitespace ? 'ws' : ''].filter(Boolean).join('#')
    : ''
  const patchHashes = useMemo(() => {
    const map = new Map<string, string>()
    for (const [path, entry] of Object.entries(patches)) {
      if (entry?.patch) map.set(path, patchHash(entry.patch))
    }
    return map
  }, [patches])
  const testPaths = useMemo(
    () => new Set(items.filter((item) => isTestFilePath(item.path)).map((item) => item.path)),
    [items]
  )
  const hiddenTestCount = hideTests ? testPaths.size : 0
  const shownItems = useMemo(
    () => (hideTests ? items.filter((item) => !testPaths.has(item.path)) : items),
    [hideTests, items, testPaths]
  )
  const viewedCandidates = useMemo(
    () => shownItems.map((item) => ({ path: item.path, hash: patchHashes.get(item.path) ?? null })),
    [shownItems, patchHashes]
  )
  const viewedPaths = useMemo(
    () => viewedPathsOf(viewed, viewedRoot, viewedCandidates),
    [viewed, viewedRoot, viewedCandidates]
  )

  const large = useMemo(() => isLargeDiff(shownItems), [shownItems])
  useEffect(() => {
    if (!unsizedInitRef.current || fileList.paneWidth <= 0) return
    unsizedInitRef.current = false
    if (fileList.compact) setExpanded(onlyFirst(firstTextDiffPath(items, patches, hideTestsRef.current)))
  }, [fileList.paneWidth, fileList.compact, items, patches])
  const binaryPaths = useMemo(
    () => new Set(shownItems.filter((item) => resolvePatchSource(item.path, patches[item.path]).kind === 'binary').map((item) => item.path)),
    [shownItems, patches]
  )
  const diffItems = useMemo(() => shownItems.filter((item) => !binaryPaths.has(item.path)), [shownItems, binaryPaths])
  const binaryItems = useMemo(() => shownItems.filter((item) => binaryPaths.has(item.path)), [shownItems, binaryPaths])
  const openCount = useMemo(() => diffItems.filter((item) => expanded.has(item.path)).length, [diffItems, expanded])
  const largeBanner = !large || (openCount > 0 && openCount >= diffItems.length) ? '' : openCount > 0 ? text.largeDiffSome(openCount) : text.largeDiffBanner
  const narrow = fileList.paneWidth > 0 && fileList.paneWidth < 560
  const mode: DiffViewMode = layout === 'split' && narrow ? 'unified' : layout

  const shownDirs = useMemo(() => distinctChangeDirs(shownItems.map((item) => item.path)), [shownItems])
  const treeRows = useMemo(() => flattenFileTree(buildFileTree(shownItems), collapsedDirs), [shownItems, collapsedDirs])
  const tabbableRowPath = useMemo(() => {
    const paths = treeRows.map((row) => row.path)
    if (activePath && paths.includes(activePath)) return activePath
    return paths[0] ?? null
  }, [treeRows, activePath])
  const itemByPath = useMemo(() => new Map(items.map((item) => [item.path, item])), [items])
  const selectFile = useCallback((path: string): void => {
    setActivePath(path)
    if (binaryPaths.has(path)) setBinaryOpen(true)
    setExpanded((prev) => {
      if (prev.has(path)) return prev
      const next = new Set(prev)
      next.add(path)
      return next
    })
    setReveal((prev) => ({ path, seq: (prev?.seq ?? 0) + 1 }))
  }, [binaryPaths])

  const showConflictFile = useCallback(
    (path: string): void => {
      const norm = path.replaceAll('\\', '/')
      const hit = itemByPath.has(norm) ? norm : items.find((item) => item.path === norm || item.path.endsWith(`/${norm}`))?.path
      if (hit) selectFile(hit)
    },
    [itemByPath, items, selectFile]
  )

  const toggleFile = useCallback((path: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const toggleDir = useCallback((path: string): void => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const toggleHideTests = useCallback((): void => {
    const next = !hideTests
    setHideTests(next)
    writeHideTestFiles(next)
  }, [hideTests])

  const toggleViewed = useCallback(
    (path: string, next: boolean): void => {
      setViewed((prev) => withFileViewed(prev, viewedRoot, path, patchHashes.get(path) ?? null, next))
    },
    [patchHashes, viewedRoot]
  )

  useEffect(() => {
    writeViewedFiles(viewed)
  }, [viewed])

  useEffect(() => {
    if (!viewedRoot || patchHashes.size === 0) return
    setViewed((prev) =>
      reconcileViewedFiles(
        prev,
        viewedRoot,
        [...patchHashes].map(([path, hash]) => ({ path, hash }))
      )
    )
  }, [patchHashes, viewedRoot])

  useEffect(() => {
    if (!reveal) return
    const scroller = scrollerRef.current
    const node = scroller?.querySelector<HTMLElement>(`[data-path="${CSS.escape(reveal.path)}"]`)
    if (!scroller || !node) return
    revealAtRef.current = Date.now()
    scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  }, [reveal])

  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return undefined
    let frame = 0
    const onScroll = (): void => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (Date.now() - revealAtRef.current < 250) return
        const top = scroller.getBoundingClientRect().top + 32
        for (const section of scroller.querySelectorAll<HTMLElement>('[data-path]')) {
          if (section.getBoundingClientRect().bottom > top) {
            const path = section.dataset.path ?? null
            setActivePath((prev) => (prev === path ? prev : path))
            return
          }
        }
      })
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [items.length])

  const chooseScope = (kind: ChangesScopeKind): void => {
    if (kind === scope.kind) return
    const next: ChangesScopeState = kind === 'commit' ? commitScope(headSha) : kind === 'branch' ? { kind, sha: '' } : WORKING_SCOPE
    setScopeState({ ownerId, scope: next })
  }

  const applySha = (event: FormEvent): void => {
    event.preventDefault()
    if (!isValidSha(shaDraft)) {
      setShaInvalid(true)
      return
    }
    setShaInvalid(false)
    setScopeState({ ownerId, scope: commitScope(shaDraft) })
  }

  const reload = useCallback((): void => {
    setTick((n) => n + 1)
  }, [])
  const runner = useGitAction(cwd, expected, reload)
  const clearRunner = runner.clear

  const refresh = useCallback((): void => {
    clearRunner()
    freshRef.current = true
    setTick((n) => n + 1)
  }, [clearRunner])

  useEffect(() => useStore.subscribe((state, prev) => {
    if ((state.settings?.diffIgnoreWhitespace === true) !== (prev.settings?.diffIgnoreWhitespace === true)) setTick((n) => n + 1)
  }), [])

  const autoRefreshState = useRef({ busy: false, failed: false })
  autoRefreshState.current = { busy: runner.busy !== null, failed: runner.failure !== null }
  const autoRefresh = useCallback((): void => {
    if (autoRefreshState.current.busy) return
    if (!autoRefreshState.current.failed) clearRunner()
    setTick((n) => n + 1)
  }, [clearRunner])
  useChangesAutoRefresh(visible, autoRefresh)

  useEffect(() => {
    const git = bridge()
    if (!git?.remotes) {
      setHasRemote(false)
      return undefined
    }
    let alive = true
    git
      .remotes(cwd)
      .then((list) => {
        if (alive) setHasRemote(list.length > 0)
      })
      .catch(() => {
        if (alive) setHasRemote(false)
      })
    return () => {
      alive = false
    }
  }, [cwd, tick])

  const pushNow = async (kind: 'push' | 'publish'): Promise<void> => {
    await runner.run({ kind: 'push', remote: null, setUpstream: kind === 'publish' || !repo?.upstream, branch: repo?.branch ?? null })
  }

  const commitAttempt = useRef<{ input: object; andPush: boolean; ownerId: string; branch?: string | null } | null>(null)
  const commitNow = async (andPush: boolean): Promise<void> => {
    const input = { kind: 'commit' as const, message: message.trim() }
    commitAttempt.current = { input, andPush, ownerId, branch: repo?.branch }
    const res = await runner.run(input)
    if (!res?.ok) return
    setMessage('')
    if (andPush) await pushNow(repo?.upstream ? 'push' : 'publish')
  }

  const requestPush = (kind: 'push' | 'publish'): void => {
    if (needsDefaultBranchConfirm(kind, repo?.branch)) setConfirm(kind)
    else void pushNow(kind)
  }

  const requestCommit = (andPush: boolean): void => {
    if (andPush && needsDefaultBranchConfirm('commit-push', repo?.branch)) setConfirm('commit-push')
    else void commitNow(andPush)
  }

  const fetchNow = (): void => {
    void runner.run({ kind: 'fetch', remote: null })
  }

  const canDiff = loader !== undefined
  const hasEntries = Boolean(source.changes || source.entries)
  const hasTracked = (repo?.stagedCount ?? 0) + (repo?.unstagedCount ?? 0) > 0
  const canAct = Boolean(bridge()?.action) && Boolean(expected) && owner.active
  const discardOwner = useMemo(
    () => ({ ownerId, sessionId: owner.sessionId, generation, root: repo?.root, worktreeId: repo?.worktreeId, active: owner.active, visible, scopeKind }),
    [ownerId, owner.sessionId, generation, repo?.root, repo?.worktreeId, owner.active, visible, scopeKind]
  )
  const [pendingDiscard, setDiscard] = useState<{
    owner: typeof discardOwner
    item: ChangeItem
    root: string
    paths: string[]
    expected: GitActionExpected
    confirmation: string
  } | null>(null)
  const discard = pendingDiscard?.owner === discardOwner ? pendingDiscard : null
  const discardDisabled = !canAct || !visible || !repo || runner.busy !== null || initRef.current !== initKey || (!!meta.pathScope && meta.pathScope !== '.')
  const revertLabel = t('changes.revert')
  const run = runner.run
  const gitRevert = useMemo(() => {
    if (scopeKind !== 'working') return undefined
    const onPress = async (item: ChangeItem): Promise<void> => {
      const root = discardOwner.root
      if (discardDisabled || !expected || !root) return
      const paths = unstagePaths(item)
      const res = await run({ kind: 'prepare-discard', root, paths, expected })
      if (res?.ok && res.discardConfirmation) {
        setDiscard({ owner: discardOwner, item, root, paths, expected, confirmation: res.discardConfirmation })
      }
    }
    return { label: revertLabel, disabled: discardDisabled, onPress }
  }, [scopeKind, revertLabel, discardDisabled, discardOwner, expected, run])
  const sync = repo
    ? primaryAction({
        stagedCount: 0,
        changedCount: 0,
        branch: repo.branch,
        detached: repo.detached,
        unborn: repo.unborn,
        upstream: repo.upstream,
        ahead: repo.ahead,
        behind: repo.behind,
        hasRemote,
        hasMessage: false
      })
    : null
  const canPush = canAct && !!sync && (sync.kind === 'push' || sync.kind === 'publish') && sync.reason === null
  const pushKind: 'push' | 'publish' = sync?.kind === 'publish' ? 'publish' : 'push'
  const scopeLabels: Record<ChangesScopeKind, string> = {
    working: text.scopeWorking,
    branch: text.scopeBranch,
    commit: text.scopeCommit
  }

  const branchLabel = repo ? (repo.detached ? [text.detached, repo.head?.slice(0, 7)].filter(Boolean).join(' ') : repo.branch ?? text.noBranch) : ''
  const changeCount = repo ? (scope.kind === 'working' ? repo.changedCount : items.length) : null
  const countWord = `${text.changed}${repo?.unborn ? ` \u00b7 ${text.unborn}` : ''}`
  const countLabel = changeCount === null ? '' : `${changeCount} ${countWord}`
  const lineTotals = useMemo(() => {
    let added = 0
    let removed = 0
    let known = false
    for (const item of items) {
      const patch = patches[item.path]?.patch
      const counts =
        item.added !== undefined || item.removed !== undefined
          ? { added: item.added ?? 0, removed: item.removed ?? 0 }
          : patch
            ? patchLineCounts(patch)
            : null
      if (!counts) continue
      known = true
      added += counts.added
      removed += counts.removed
    }
    if (known) return { added, removed }
    return meta.added !== null && meta.removed !== null ? { added: meta.added, removed: meta.removed } : null
  }, [items, patches, meta.added, meta.removed])

  const ScopeIcon = SCOPE_ICONS[scope.kind]
  const notRepo = probed && !loading && !repo && !error
  const scopeMenu = source.changes && !notRepo ? (
    <Menu>
      <MenuTrigger
        render={
          <CossButton
            size="2xs"
            variant="ghost"
            aria-label={`${text.scopeLabel} ${scopeLabels[scope.kind]}`}
            title={repo?.root ? `${scopeLabels[scope.kind]}\n${repo.root}` : scopeLabels[scope.kind]}
            className="changes-pane__scope"
          />
        }
      >
        <span className="ui-btn__icon" aria-hidden="true">
          <ScopeIcon size={14} />
        </span>
        <span className="changes-pane__clip">{scopeLabels[scope.kind]}</span>
        <ChevronDown size={12} className="size-3" aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="end" aria-label={text.scopeLabel}>
        <MenuRadioGroup value={scope.kind} onValueChange={(key) => chooseScope(String(key) as ChangesScopeKind)}>
          {SCOPE_KINDS.map((kind) => (
            <MenuRadioItem key={kind} id={kind} value={kind} label={scopeLabels[kind]}>
              {scopeLabels[kind]}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  ) : null

  const refreshButton = (
    <IconButton size="sm" aria-label={text.refresh} isDisabled={loading} onPress={refresh}>
      <RefreshCw size={14} aria-hidden="true" />
    </IconButton>
  )

  const branchButton =
    repo && branchLabel ? (
      <Button
        ref={branchRef}
        size="sm"
        variant="ghost"
        className="changes-pane__branch"
        icon={<GitBranch size={14} />}
        trailingIcon={<ChevronDown size={12} />}
        aria-label={t('gitflow.branch.trigger', { branch: branchLabel })}
        aria-haspopup="dialog"
        aria-expanded={branchOpen}
        isDisabled={!owner.active}
        onPress={() => setBranchOpen((open) => !open)}
        data-testid="changes-branch"
      >
        {repo?.detached ? (
          <span className="changes-pane__clip" title={branchLabel}>
            <span className="changes-pane__long">{branchLabel}</span>
            <span className="changes-pane__short changes-pane__head-sha">{repo.head?.slice(0, 7) || 'HEAD'}</span>
          </span>
        ) : (
          <>
            <MiddleTruncate className="changes-pane__clip changes-pane__long" value={branchLabel} />
            <span className="changes-pane__short changes-pane__tail" title={branchLabel}>
              <span>{branchLabel}</span>
            </span>
          </>
        )}
      </Button>
    ) : null

  const syncLabel =
    repo && repo.upstream && (repo.ahead > 0 || repo.behind > 0)
      ? t('gitflow.aheadBehind', { ahead: repo.ahead, behind: repo.behind })
      : ''
  const syncMark = syncLabel ? (
    <span className="changes-pane__sync ui-meta-num" role="img" aria-label={syncLabel} data-testid="changes-sync">
      {`\u2191${repo?.ahead ?? 0} \u2193${repo?.behind ?? 0}`}
    </span>
  ) : null

  const syncButtons = repo ? (
    <>
      <IconButton
        size="sm"
        aria-label={t('gitflow.fetch')}
        tooltip={hasRemote ? t('gitflow.fetch') : t('gitflow.reason.noRemote')}
        isDisabled={!hasRemote || !canAct || runner.busy !== null}
        isPending={runner.busy === 'fetch'}
        onPress={fetchNow}
        data-testid="changes-fetch"
      >
        <CloudDownload size={14} aria-hidden="true" />
      </IconButton>
      <IconButton
        size="sm"
        aria-label={pushKind === 'publish' ? t('gitflow.action.publish') : t('gitflow.action.push')}
        tooltip={
          canPush
            ? pushKind === 'publish'
              ? t('gitflow.action.publish')
              : t('gitflow.pushCount', { count: repo.ahead })
            : sync?.reason
              ? t(REASON_KEY[sync.reason], { upstream: repo.upstream ?? '', ahead: repo.ahead, behind: repo.behind })
              : t('gitflow.action.upToDate')
        }
        isDisabled={!canPush || runner.busy !== null}
        isPending={runner.busy === 'push'}
        onPress={() => requestPush(pushKind)}
        data-testid="changes-push"
      >
        <CloudUpload size={14} aria-hidden="true" />
      </IconButton>
    </>
  ) : null

  const listToggle = fileList.canFit ? (
    <Toggle
      icon
      aria-label={fileList.shown ? text.hideFileList : text.showFileList}
      pressed={fileList.shown}
      onPressedChange={fileList.toggle}
    >
      <List size={14} aria-hidden="true" />
    </Toggle>
  ) : null

  const displayMenu: PaneMenuItem[] = [
    ...(fileList.canFit
      ? [{ id: 'changes:files', label: text.showFileList, checked: fileList.shown === true, onAction: fileList.toggle }]
      : []),
    {
      id: 'changes:tests',
      label: t('changes.hideTests'),
      checked: hideTests === true,
      disabled: testPaths.size === 0,
      onAction: toggleHideTests
    },
    {
      id: 'changes:collapse',
      label: text.collapseAll,
      onAction: () => {
        setExpanded(new Set())
        setBinaryOpen(false)
      }
    },
    {
      id: 'changes:expand',
      label: text.expandAll,
      disabled: large,
      onAction: () => {
        setExpanded(new Set(items.map((item) => item.path)))
        setBinaryOpen(true)
      }
    },
    {
      id: 'changes:split',
      label: narrow ? `${text.layoutSplit} · ${text.splitNeedsWidth}` : text.layoutSplit,
      checked: layout === 'split' && !narrow,
      disabled: narrow,
      onAction: () => {
        const next: DiffViewMode = layout === 'split' ? 'unified' : 'split'
        setLayout(next)
        writeLayout(next)
      }
    },
    { id: 'changes:refresh', label: text.refresh, onAction: refresh }
  ]
  usePaneMenu('changes', displayMenu)

  const onTreeKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-row-path]')
    if (!row) return
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-row-path]')]
    const index = rows.indexOf(row)
    const path = row.dataset.rowPath ?? ''
    const isDir = row.dataset.rowKind === 'dir'
    const focus = (at: number): void => rows[Math.max(0, Math.min(rows.length - 1, at))]?.focus()
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focus(index + 1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      focus(index - 1)
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      focus(0)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      focus(rows.length - 1)
      return
    }
    if (!isDir) return
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      if (collapsedDirs.has(path)) toggleDir(path)
      else focus(index + 1)
      return
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (!collapsedDirs.has(path)) toggleDir(path)
      else focus(index - 1)
    }
  }

  const annotate = useMemo<ChangesAnnotate>(() => {
    const commentLang: CommentLang = resolvedLang.toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN'
    return {
      labels: {
        add: t('changes.annotateAdd'),
        line: (line) => t('changes.annotateLine', { line }),
        lines: (start, end) => t('changes.annotateLines', { start, end }),
        placeholder: t('changes.annotatePlaceholder'),
        submit: t('changes.annotateSubmit'),
        cancel: t('changes.annotateCancel'),
        hint: t('changes.annotateHint')
      },
      onComment: (path, annotation) => {
        const serialized = serializeLineComment({
          path,
          start: annotation.start,
          end: annotation.end,
          code: annotation.code,
          text: annotation.text,
          lang: commentLang
        })
        if (serialized) useStore.getState().insertIntoComposer(serialized)
      }
    }
  }, [resolvedLang, t])

  const head = (
    <>
      {scopeMenu ? (
        <PaneTitle>
          <span className="changes-pane__title">
            {branchButton}
            {syncMark}
            {scopeMenu}
            {countLabel && changeCount ? (
              <span className="changes-pane__count" title={countLabel} data-testid="changes-stats">
                <FileDiff size={12} aria-hidden className="changes-pane__count-icon" />
                {changeCount}
                <span className="changes-pane__count-word"> {countWord}</span>
              </span>
            ) : null}
            {!fileList.shown && shownItems.length > 0 ? (
              <span className="changes-pane__count changes-pane__viewed-head" data-testid="changes-viewed-head">
                {t('changes.viewedOf', { viewed: viewedPaths.size, total: shownItems.length })}
              </span>
            ) : null}
            {countLabel && lineTotals ? (
              <DiffStat
                added={lineTotals.added}
                removed={lineTotals.removed}
                hideZero
                className="changes-pane__totals"
                data-testid="changes-line-totals"
                aria-label={text.totalLines(lineTotals.added, lineTotals.removed)}
              />
            ) : null}
          </span>
        </PaneTitle>
      ) : null}
      <PaneTools>
        {syncButtons}
        {repo ? <CreatePullRequestButton cwd={cwd} /> : null}
        {listToggle}
        {refreshButton}
      </PaneTools>
    </>
  )

  const doneText = (() => {
    const done = runner.done
    if (!done) return ''
    if (done.kind === 'commit') return t('gitflow.done.commit', { commit: done.commit ?? '' })
    if (done.kind === 'push') return t('gitflow.done.push')
    if (done.kind === 'fetch') return t('gitflow.done.fetch')
    return ''
  })()

  const problem = repo ? '' : error ? classifyProblem(error, text) : text.notRepo
  const compareWith = compareLabel(scope, meta)
  const needsSha = scope.kind === 'commit' && !request
  const showEmpty = items.length === 0
  const subdir = scope.kind === 'working' && meta.pathScope && meta.pathScope !== '.' ? meta.pathScope : null
  const elsewhere = repo?.changedCount ?? 0

  return (
    <section className={cx('changes-pane', className)} aria-label={text.title} ref={fileList.hostRef} data-compact={fileList.compact ? '' : undefined}>
      {head}
      {runner.failure ? (
        <GitFailureNotice
          className="changes-pane__hint"
          view={runner.failure.view}
          busy={runner.busy !== null}
          onRetry={() => {
            const input = runner.failure?.input
            if (input?.kind === 'commit') {
              const attempt = commitAttempt.current
              if (attempt?.input === input && attempt.ownerId === ownerId && attempt.branch === repo?.branch &&
                  canAct && visible && scope.kind === 'working' && message.trim()) requestCommit(attempt.andPush)
            } else if (input) void runner.run(input)
          }}
          onRefresh={refresh}
          onNext={(next) => (next === 'fetch' ? fetchNow() : requestPush('publish'))}
          onDismiss={runner.clear}
        />
      ) : null}
      {doneText ? (
        <Notice variant="hint" tone="ok" className="changes-pane__hint" data-testid="git-done">
          {doneText}
        </Notice>
      ) : null}
      {!owner.active ? hint(text.inactiveHint) : null}
      {repo && scope.kind !== 'working' ? (
        <div className="changes-pane__summary">
          <div className="changes-pane__compare">
            {compareWith ? <span className="changes-pane__compare-label" title={compareWith}>{text.compareWith(compareWith)}</span> : null}
          </div>
          {scope.kind === 'commit' ? (
            <form className="changes-pane__sha" onSubmit={applySha}>
              <TextField
                aria-label={text.shaLabel}
                className="changes-pane__sha-field"
                value={shaDraft}
                onChange={(value) => {
                  setShaDraft(value)
                  setShaInvalid(false)
                }}
                isInvalid={shaInvalid}
                errorMessage={text.shaInvalid}
                placeholder={text.shaPlaceholder}
              />
              <Button size="sm" type="submit">
                {text.shaApply}
              </Button>
            </form>
          ) : null}
        </div>
      ) : null}
      {loading && !repo ? (
        <EmptyState size="sm" role="status" icon={<Spinner size="sm" />} title={text.loading} className="changes-pane__empty" data-testid="changes-loading" />
      ) : null}
      {!loading && problem ? (
        error ? (
          <Notice
            tone="fail"
            compact
            className="changes-pane__hint"
            data-testid="changes-git-error"
            action={
              <Button size="xs" onPress={refresh}>
                {text.retry}
              </Button>
            }
          >
            {problem}
          </Notice>
        ) : notRepo && owner.active ? (
          <SessionChanges cwd={cwd} tick={tick} text={text} lang={resolvedLang} mode={mode} schedule={schedule} annotate={annotate} onRefresh={refresh} />
        ) : (
          <EmptyState size="sm" title={problem} className="changes-pane__empty" />
        )
      ) : null}
      {repo ? (
        <>
          {!hasEntries && hasTracked ? hint(text.entriesLimited) : null}
          {listError ? (
            <Notice
              tone="fail"
              compact
              className="changes-pane__hint"
              action={
                <Button size="xs" onPress={refresh}>
                  {text.retry}
                </Button>
              }
            >
              {text.entriesFailed(listError)}
            </Notice>
          ) : null}
          {!canDiff ? hint(text.noDiffChannel) : null}
          {needsSha ? hint(text.shaNeeded) : null}
          {subdir && !listError && !loading
            ? hint(showEmpty && elsewhere > 0 ? text.subdirClean(subdir, elsewhere) : text.subdirScope(subdir), 'changes-subdir-hint')
            : null}
          {hiddenTestCount > 0 ? hint(t('changes.testsHidden', { count: hiddenTestCount }), 'changes-tests-hidden') : null}
          {truncated && !listError ? hint(t('gitflow.truncated', { count: items.length }), 'changes-truncated') : null}
          {showEmpty ? (
            scope.kind === 'working' ? (
              !hasTracked && !listError && !subdir ? <EmptyState size="sm" title={text.clean} className="changes-pane__empty" /> : null
            ) : !loading && !listError && !needsSha ? (
              <EmptyState size="sm" title={text.scopeEmpty} className="changes-pane__empty" />
            ) : null
          ) : (
            <div className="changes-pane__layout" data-dragging={fileList.dragging || undefined}>
              {fileList.shown ? (
                <div className="changes-pane__files" style={{ width: fileList.width }}>
                  <div className="changes-pane__files-head">
                    <span className="changes-pane__files-stat">
                      {t('changes.viewedOf', { viewed: viewedPaths.size, total: shownItems.length })}
                    </span>
                    {testPaths.size > 0 ? (
                      <Toggle
                        icon
                        size="xs"
                        aria-label={hideTests ? t('changes.showTests') : t('changes.hideTests')}
                        pressed={hideTests}
                        data-testid="changes-hide-tests"
                        onPressedChange={toggleHideTests}
                      >
                        <FlaskConical size={12} aria-hidden="true" />
                      </Toggle>
                    ) : null}
                  </div>
                  <div className="changes-pane__tree" role="tree" aria-label={text.filesTitle} onKeyDown={onTreeKeyDown}>
                    {treeRows.map((row) => {
                      if (row.kind === 'dir') {
                        return (
                          <TreeRow
                            key={`dir:${row.path}`}
                            role="treeitem"
                            depth={row.depth}
                            expanded={!collapsedDirs.has(row.path)}
                            aria-level={row.depth + 1}
                            data-row-path={row.path}
                            data-row-kind="dir"
                            tabIndex={row.path === tabbableRowPath ? 0 : -1}
                            className="changes-pane__row"
                            onClick={() => toggleDir(row.path)}
                          >
                            {row.name}
                          </TreeRow>
                        )
                      }
                      const entry = itemByPath.get(row.path)
                      const seen = viewedPaths.has(row.path)
                      const selected = activePath === row.path
                      return (
                        <div key={`file:${row.path}`} className="changes-pane__item" role="none" data-viewed={seen ? '' : undefined}>
                          <TreeRow
                            role="treeitem"
                            depth={row.depth}
                            aria-level={row.depth + 1}
                            aria-selected={selected}
                            data-selected={selected ? '' : undefined}
                            data-row-path={row.path}
                            data-row-kind="file"
                            tabIndex={row.path === tabbableRowPath ? 0 : -1}
                            className="changes-pane__row"
                            muted={seen}
                            icon={<FileTypeIcon name={row.path} size={12} />}
                            trailing={
                              !binaryPaths.has(row.path) && (entry?.added !== undefined || entry?.removed !== undefined) ? (
                                <DiffStat added={entry?.added ?? 0} removed={entry?.removed ?? 0} hideZero />
                              ) : undefined
                            }
                            onClick={() => selectFile(row.path)}
                          >
                            {row.name}
                          </TreeRow>
                          <Toggle
                            className="changes-pane__viewed"
                            icon
                            size="xs"
                            aria-label={seen ? t('changes.markUnviewed', { path: row.path }) : t('changes.markViewed', { path: row.path })}
                            pressed={seen}
                            onPressedChange={(next) => toggleViewed(row.path, next)}
                          >
                            <Eye size={12} aria-hidden="true" />
                          </Toggle>
                        </div>
                      )
                    })}
                  </div>
                  <div
                    className="changes-pane__divider"
                    role="separator"
                    tabIndex={0}
                    aria-label={text.resizeFileList}
                    aria-orientation="vertical"
                    aria-valuemin={160}
                    aria-valuemax={Math.round(fileList.limit)}
                    aria-valuenow={Math.round(fileList.width)}
                    onPointerDown={fileList.onDividerPointerDown}
                    onKeyDown={fileList.onDividerKeyDown}
                    onDoubleClick={fileList.resetWidth}
                  />
                </div>
              ) : fileList.canFit ? (
                <div
                  className="changes-pane__edge"
                  role="separator"
                  tabIndex={0}
                  aria-label={text.showFileList}
                  aria-orientation="vertical"
                  aria-valuemin={0}
                  aria-valuemax={640}
                  aria-valuenow={0}
                  onClick={fileList.show}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'ArrowLeft') return
                    event.preventDefault()
                    fileList.show()
                  }}
                />
              ) : null}
              <div className="changes-pane__main" ref={scrollerRef} tabIndex={-1}>
                {largeBanner ? hint(largeBanner, undefined, 'changes-pane__banner') : null}
                {diffItems.map((item) => (
                  <ChangesFileDiff
                    key={item.path}
                    item={item}
                    dir={shownDirs.get(item.path) ?? ''}
                    entry={patches[item.path]}
                    cwd={cwd}
                    request={request ?? WORKING_SCOPE}
                    loader={loader}
                    schedule={schedule}
                    tick={tick}
                    lang={resolvedLang}
                    text={text}
                    mode={mode}
                    expanded={expanded.has(item.path)}
                    onToggle={toggleFile}
                    onRetry={refresh}
                    annotate={annotate}
                    revert={gitRevert}
                  />
                ))}
                {binaryItems.length > 0 ? (
                  <ChangesBinaryGroup
                    items={binaryItems}
                    expanded={binaryOpen}
                    onToggle={() => setBinaryOpen((open) => !open)}
                    dirs={shownDirs}
                    lang={resolvedLang}
                    text={text}
                  />
                ) : null}
              </div>
            </div>
          )}
          {scope.kind === 'working' ? (
            <CommitPanel
              items={items}
              repo={repo}
              hasRemote={hasRemote}
              active={owner.active}
              ready={canAct}
              busy={runner.busy}
              message={message}
              lang={resolvedLang}
              text={text}
              onMessageChange={setMessage}
              onStage={(item) => void runner.run({ kind: 'stage', paths: [item.path] })}
              onUnstage={(item) => void runner.run({ kind: 'unstage', paths: unstagePaths(item) })}
              onStageAll={() => void runner.run({ kind: 'stage-all' })}
              onUnstageAll={() => void runner.run({ kind: 'unstage-all' })}
              onCommit={requestCommit}
              onPush={requestPush}
              onOpenFile={selectFile}
            />
          ) : null}
        </>
      ) : null}
      {repo ? (
        <BranchPicker
          cwd={cwd}
          triggerRef={branchRef}
          isOpen={branchOpen}
          onOpenChange={setBranchOpen}
          onChanged={refresh}
          onShowFile={showConflictFile}
        />
      ) : null}
      <ConfirmDialog
        isOpen={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null)
        }}
        title={t('gitflow.confirmPush.title', { branch: repo?.branch ?? '' })}
        description={t('gitflow.confirmPush.desc', { branch: repo?.branch ?? '' })}
        confirmLabel={confirm === 'commit-push' ? t('gitflow.action.commitPush') : t('gitflow.confirmPush.confirm')}
        onConfirm={() => {
          const kind = confirm
          setConfirm(null)
          if (kind === 'commit-push') void commitNow(true)
          else if (kind) void pushNow(kind)
        }}
        data-testid="git-confirm-push"
      />
      <ConfirmDialog
        isOpen={discard !== null}
        onOpenChange={(open) => {
          if (!open) setDiscard(null)
        }}
        title={t('changes.revertTitle', { name: discard ? splitChangePath(discard.item.path).name : '' })}
        description={discard && (discard.item.untracked || /A|\?/.test(discard.item.status)) ? t('changes.revertNewDesc') : t('changes.revertGitDesc')}
        confirmLabel={t('changes.revertConfirm')}
        tone="danger"
        onConfirm={() => {
          setDiscard(null)
          if (!discard || discardDisabled) return
          const { root, paths, expected, confirmation } = discard
          void runner.run({ kind: 'discard', root, paths, expected, confirmation })
        }}
        confirmTestId="changes-revert-ok"
        data-testid="changes-revert-confirm"
      />
    </section>
  )
}

function hint(message: string, testId?: string, className = 'changes-pane__hint'): ReactElement {
  return (
    <Notice variant="hint" className={className} data-testid={testId}>
      {message}
    </Notice>
  )
}

import { useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { ArrowDownWideNarrow, ArrowUpNarrowWide, CircleCheck, CircleDashed, CircleX, ListFilter, RefreshCw, UserRound } from '../../ui/icons'
import { useI18n, useT, type MessageKey } from '../../i18n'
import {
  Badge,
  Button,
  Checkbox,
  DiffStat,
  EmptyState,
  IconButton,
  ListBoxItem,
  MiddleTruncate,
  Notice,
  SearchField,
  SegmentedControl,
  Select,
  Skeleton,
  Spinner
} from '../../ui'
import { Toggle, ToggleGroup } from '../../ui-coss/toggle'
import { Popover, PopoverPopup, useAnchoredPopover } from '../../ui-coss/popover'
import { Select as CossSelect, SelectItem, SelectPopup, SelectTrigger, SelectValue } from '../../ui-coss/select'
import type { GhPrListState, GhPrLabelJson, GithubStatus } from '../../../../shared/github'
import type { PullRequestsPaneProps } from '../workbench/types'
import { ageOf, filterByListState, filterPrRows, normalizePrRow, type PrChecks, type PrRow } from './pr-model'
import {
  activeFilterCount,
  AUTHOR_ME,
  buildListOptions,
  canLoadMorePrs,
  DEFAULT_LIST_FILTERS,
  toggleLabel,
  type PrDraftFilter,
  type PrListFilters,
  type PrReviewFilter,
  type PrSortKey
} from './pr-actions-model'
import { prActionText, type PrActionText } from './pr-action-text'
import { CopyCommand, stateTone, checksDot as checkDot } from './PullRequestDetail'
import { CreatePullRequestButton } from './CreatePullRequest'
import { openPanelSurface } from '../workbench/panel-actions'
import { pullRequestSurface } from '../../state/right-panel'
import './pull-requests.css'
import './pr-actions.css'

const LIST_STATES: readonly { id: GhPrListState; label: MessageKey }[] = [
  { id: 'open', label: 'github.pr.tab.open' },
  { id: 'merged', label: 'github.pr.tab.merged' },
  { id: 'closed', label: 'github.pr.tab.closed' },
  { id: 'all', label: 'github.pr.tab.all' }
]

const EMPTY_TITLES: Record<GhPrListState, MessageKey> = {
  open: 'github.pr.empty.open',
  merged: 'github.pr.empty.merged',
  closed: 'github.pr.empty.closed',
  all: 'github.pr.empty.all'
}

const REVIEW_FILTERS: readonly PrReviewFilter[] = ['any', 'required', 'approved', 'changes_requested', 'none']
const SORT_KEYS: readonly PrSortKey[] = ['updated', 'created', 'comments']
function CheckGlyph({ state }: { state: ReturnType<typeof checkDot> }): ReactElement {
  if (state === 'ok') return <CircleCheck size={12} aria-hidden />
  if (state === 'fail') return <CircleX size={12} aria-hidden />
  return <CircleDashed size={12} aria-hidden />
}
const ALL_AUTHORS = '*'

function reviewBadge(decision: string, text: PrActionText['list']): { label: string; tone: 'ok' | 'fail' | 'ask' } | null {
  const value = decision.toUpperCase()
  if (value === 'APPROVED') return { label: text.reviewOptions.approved, tone: 'ok' }
  if (value === 'CHANGES_REQUESTED') return { label: text.reviewOptions.changes_requested, tone: 'fail' }
  if (value === 'REVIEW_REQUIRED') return { label: text.reviewOptions.required, tone: 'ask' }
  return null
}

interface FilterPanelProps {
  cwd: string
  viewer: string
  filters: PrListFilters
  onChange: (next: PrListFilters) => void
  text: PrActionText['list']
}

function FilterPanel({ cwd, viewer, filters, onChange, text }: FilterPanelProps): ReactElement {
  const [labels, setLabels] = useState<GhPrLabelJson[] | null>(null)
  const [authors, setAuthors] = useState<string[]>([])
  const [query, setQuery] = useState('')
  useEffect(() => {
    let alive = true
    const github = window.yan?.github
    if (!github) return undefined
    void github
      .candidates(cwd, { kind: 'reviewers', perPage: 100 })
      .then((res) => {
        if (alive && res.ok) setAuthors((res.reviewers ?? []).map((item) => item.login ?? '').filter(Boolean))
      })
      .catch(() => undefined)
    void github
      .candidates(cwd, { kind: 'labels', perPage: 100 })
      .then((res) => {
        if (alive) setLabels(res.ok ? (res.labels ?? []) : [])
      })
      .catch(() => {
        if (alive) setLabels([])
      })
    return () => {
      alive = false
    }
  }, [cwd])
  const others = authors.filter((login) => login !== viewer && login !== AUTHOR_ME)
  const authorOptions = filters.author && filters.author !== AUTHOR_ME && !others.includes(filters.author) ? [filters.author, ...others] : others
  const authorLabel = (login: string): string => (login === ALL_AUTHORS ? text.authorAll : login === AUTHOR_ME ? text.authorMe(viewer) : login)
  const needle = query.trim().toLowerCase()
  const shown = (labels ?? []).filter((label) => label.name && (!needle || label.name.toLowerCase().includes(needle)))
  const set = (patch: Partial<PrListFilters>): void => onChange({ ...filters, ...patch })
  const authorItems = [ALL_AUTHORS, AUTHOR_ME, ...authorOptions].map((login) => ({ value: login, label: authorLabel(login) }))
  const reviewItems = REVIEW_FILTERS.map((item) => ({ value: item, label: text.reviewOptions[item] }))
  const authorLabelId = useId()
  const reviewLabelId = useId()
  return (
    <div className="gh-pr-filter" data-testid="gh-pr-filter-panel">
      <div className="gh-pr-filter__row">
        <span className="gh-pr-filter__label ui-field__label" id={authorLabelId}>{text.author}</span>
        <CossSelect
          items={authorItems}
          value={filters.author || ALL_AUTHORS}
          onValueChange={(key) => key != null && set({ author: String(key) === ALL_AUTHORS ? '' : String(key) })}
        >
          <SelectTrigger size="sm" aria-labelledby={authorLabelId} data-testid="gh-pr-filter-author">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {authorItems.map((item) => (
              <SelectItem key={item.value} value={item.value} data-testid={item.value === AUTHOR_ME ? 'gh-pr-filter-author-me' : undefined}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </CossSelect>
      </div>
      <div className="gh-pr-filter__row">
        <span className="gh-pr-filter__label ui-field__label">{text.draft}</span>
        <SegmentedControl<PrDraftFilter>
          label={text.draft}
          value={filters.draft}
          onChange={(value) => set({ draft: value })}
          options={[
            { value: 'any', label: text.draftAny },
            { value: 'draft', label: text.draftOnly, testId: 'gh-pr-filter-draft' },
            { value: 'ready', label: text.readyOnly }
          ]}
        />
      </div>
      <div className="gh-pr-filter__row">
        <span className="gh-pr-filter__label ui-field__label" id={reviewLabelId}>{text.review}</span>
        <CossSelect
          items={reviewItems}
          value={filters.review}
          onValueChange={(key) => key != null && set({ review: String(key) as PrReviewFilter })}
        >
          <SelectTrigger size="sm" aria-labelledby={reviewLabelId} data-testid="gh-pr-filter-review">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {reviewItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </CossSelect>
      </div>
      <div className="gh-pr-filter__labels">
        <span className="gh-pr-filter__label ui-field__label">{text.labels}</span>
        <SearchField aria-label={text.labelsSearch} placeholder={text.labelsSearch} value={query} onChange={setQuery} />
        {labels === null ? (
          <Notice variant="hint" icon={<Spinner size="xs" />}>
            {text.labelsLoading}
          </Notice>
        ) : shown.length ? (
          <ul className="gh-pr-filter__label-list">
            {shown.map((label) => (
              <li key={label.name}>
                <Checkbox isSelected={filters.labels.includes(label.name ?? '')} onChange={() => set({ labels: toggleLabel(filters.labels, label.name ?? '') })}>
                  {label.name}
                </Checkbox>
              </li>
            ))}
          </ul>
        ) : (
          <Notice variant="hint">{text.labelsEmpty}</Notice>
        )}
      </div>
      <div className="gh-pr-act__footer">
        <Button
          size="xs"
          variant="ghost"
          isDisabled={!activeFilterCount(filters)}
          onPress={() => onChange({ ...DEFAULT_LIST_FILTERS, state: filters.state, sort: filters.sort, direction: filters.direction })}
          data-testid="gh-pr-filter-reset"
        >
          {text.reset}
        </Button>
      </div>
    </div>
  )
}

const statusMemory = new Map<string, GithubStatus>()
const listMemory = new Map<string, { rows: PrRow[]; hasMore: boolean }>()
const MEMORY_MAX = 12
const EARLY_LIST_FRESH_MS = 15_000

type GithubBridge = NonNullable<Window['yan']['github']>
type ListResult = ReturnType<GithubBridge['list']>

const earlyLists = new Map<string, { at: number; result: ListResult }>()

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key)
  map.set(key, value)
  while (map.size > MEMORY_MAX) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function PullRequestsPane({ owner }: PullRequestsPaneProps): ReactElement {
  const t = useT()
  const { lang } = useI18n()
  const allText = prActionText(lang)
  const actText = allText.list
  const cwd = owner.cwd
  const [status, setStatus] = useState<GithubStatus | null>(() => statusMemory.get(cwd) ?? null)
  const [statusLoading, setStatusLoading] = useState(() => !statusMemory.has(cwd))
  const [reloadToken, setReloadToken] = useState(0)
  const [filters, setFilters] = useState<PrListFilters>(DEFAULT_LIST_FILTERS)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<PrRow[]>(() => listMemory.get(`${cwd}|${JSON.stringify(buildListOptions(DEFAULT_LIST_FILTERS, 1))}`)?.rows ?? [])
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState('')
  const filterPop = useAnchoredPopover()

  const repo = status?.repo?.nameWithOwner ?? ''
  const ready = !!status && status.installed && status.authed && !!status.repo
  const listState = filters.state

  useEffect(() => {
    let alive = true
    const known = statusMemory.get(cwd) ?? null
    setStatusLoading(!known)
    setStatus(known)
    const github = window.yan?.github
    if (!github) {
      setStatus({ installed: false, authed: false, repo: null, error: t('github.pr.bridgeMissing') })
      setStatusLoading(false)
      return () => {
        alive = false
      }
    }
    const earlyKey = `${cwd}|${JSON.stringify(buildListOptions(DEFAULT_LIST_FILTERS, 1))}`
    const early = github.list(cwd, buildListOptions(DEFAULT_LIST_FILTERS, 1))
    early.catch(() => undefined)
    earlyLists.set(earlyKey, { at: Date.now(), result: early })
    void (async () => {
      try {
        const next = await github.status(cwd)
        remember(statusMemory, cwd, next)
        if (alive) setStatus(next)
      } catch (cause) {
        if (alive) {
          setStatus({
            installed: false,
            authed: false,
            repo: null,
            error: cause instanceof Error ? cause.message : String(cause)
          })
        }
      } finally {
        if (alive) setStatusLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [cwd, reloadToken, t])

  useEffect(() => {
    if (!ready || !repo) return undefined
    let alive = true
    setListLoading(true)
    const github = window.yan?.github
    if (!github) return undefined
    const options = buildListOptions(filters, page)
    const listKey = `${cwd}|${JSON.stringify(options)}`
    const known = listMemory.get(listKey)
    if (known) {
      setRows(known.rows)
      setHasMore(known.hasMore)
    }
    void (async () => {
      try {
        const earlyHit = earlyLists.get(listKey)
        earlyLists.delete(listKey)
        const res = await (earlyHit && Date.now() - earlyHit.at < EARLY_LIST_FRESH_MS ? earlyHit.result : github.list(cwd, options))
        const more = res.ok && canLoadMorePrs(options, res.hasMore)
        if (res.ok) remember(listMemory, listKey, { rows: res.items.map(normalizePrRow), hasMore: more })
        if (!alive) return
        if (!res.ok) {
          setListError(res.failure?.message || res.error || '')
          setRows([])
          setHasMore(false)
          return
        }
        setListError('')
        setRows(res.items.map(normalizePrRow))
        setHasMore(more)
      } catch (cause) {
        if (alive) setListError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        if (alive) setListLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [ready, repo, cwd, filters, page, reloadToken])

  const shown = useMemo(() => filterPrRows(filterByListState(rows, listState), query), [rows, query, listState])
  const changeFilters = (next: PrListFilters): void => {
    setFilters(next)
    setPage(1)
  }
  const activeCount = activeFilterCount(filters)
  const narrowed = activeCount > 0 || !!query.trim()
  const clearNarrowing = (): void => {
    setQuery('')
    if (activeCount) changeFilters({ ...DEFAULT_LIST_FILTERS, state: filters.state, sort: filters.sort, direction: filters.direction })
  }
  const emptyTitle = narrowed ? t('github.pr.emptyList') : t(EMPTY_TITLES[listState])

  const when = (iso: string): string => {
    const age = ageOf(iso, Date.now())
    if (age.unit === 'now') return t('github.pr.time.now')
    if (age.unit === 'minute') return t('github.pr.time.minutes', { n: age.value })
    if (age.unit === 'hour') return t('github.pr.time.hours', { n: age.value })
    if (age.unit === 'day') return t('github.pr.time.days', { n: age.value })
    if (!age.value) return ''
    return new Date(age.value).toLocaleDateString(lang === 'en-US' ? 'en-US' : 'zh-CN')
  }

  const checkText = (checks: PrChecks): string => {
    if (checks.state === 'none') return actText.checks.none
    if (checks.state === 'fail') return actText.checks.fail
    if (checks.state === 'pending') return actText.checks.pending
    return actText.checks.pass
  }

  const stateText = (state: PrRow['state']): string =>
    state === 'merged'
      ? t('github.pr.state.merged')
      : state === 'closed'
        ? t('github.pr.state.closed')
        : state === 'draft'
          ? t('github.pr.state.draft')
          : t('github.pr.state.open')

  const loadingHint = (): ReactElement => (
    <Notice variant="hint" icon={<Spinner size="xs" />} className="gh-pr-hint">
      {t('github.pr.loading')}
    </Notice>
  )

  if (statusLoading && !status) {
    return (
      <div className="gh-pr-pane" data-testid="v3-wb-pulls">
        {loadingHint()}
      </div>
    )
  }

  const reload = (): void => setReloadToken((value) => value + 1)

  const hint = (title: string, body: string, detail?: string, tip?: string, command?: string): ReactElement => (
    <EmptyState
      size="sm"
      className="gh-pr-empty"
      data-testid="gh-pr-hint"
      title={title}
      description={
        <>
          <span title={tip}>{body}</span>
          {command ? (
            <span className="gh-pr-empty__command">
              <CopyCommand value={command} label={t('github.pr.copyCommand')} copiedLabel={t('github.pr.commandCopied')} testId="gh-pr-auth-command" />
            </span>
          ) : null}
          {detail ? <code className="gh-pr-empty__detail">{detail}</code> : null}
        </>
      }
      action={
        <Button size="sm" icon={<RefreshCw size={14} aria-hidden />} onPress={reload} data-testid="gh-pr-hint-refresh">
          {t('github.pr.refresh')}
        </Button>
      }
    />
  )

  const content = (): ReactElement | null => {
    if (!status) return loadingHint()
    if (!status.installed) return hint(t('github.pr.missingGhTitle'), t('github.pr.missingGhBody'), undefined, t('github.pr.ghPrivacy'))
    if (!status.authed) return hint(t('github.pr.signedOutTitle'), t('github.pr.signedOutBody'), status.error, t('github.pr.ghPrivacy'), 'gh auth login')
    if (!status.repo) return hint(t('github.pr.notRepoTitle'), t('github.pr.notRepoBody'), status.error)
    return null
  }

  return (
    <div className="gh-pr-pane" data-testid="v3-wb-pulls">
      {ready ? (
        <>
          <div className="gh-pr-toolbar">
            <ToggleGroup
              variant="segmented"
              size="xs"
              aria-label={t('github.pr.filterLabel')}
              disallowEmpty
              value={[listState]}
              onValueChange={(keys) => {
                const next = keys[0]
                if (next !== undefined) changeFilters({ ...filters, state: next as GhPrListState })
              }}
            >
              {LIST_STATES.map((item) => (
                <Toggle key={item.id} value={item.id} data-testid={`gh-pr-tab-${item.id}`}>
                  {t(item.label)}
                </Toggle>
              ))}
            </ToggleGroup>
            <span className="gh-pr-toolbar__spacer" />
            <CreatePullRequestButton cwd={cwd} lang={lang} />
            <IconButton
              size="sm"
              variant="ghost"
              aria-label={t('github.pr.refresh')}
              onPress={reload}
              data-testid="gh-pr-refresh"
            >
              <RefreshCw size={14} aria-hidden />
            </IconButton>
          </div>
          <div className="gh-pr-toolbar gh-pr-toolbar--sub">
            <SearchField
              className="gh-pr-search"
              size="sm"
              aria-label={t('github.pr.searchPlaceholder')}
              hint={t('github.pr.searchPlaceholder')}
              placeholder={t('github.pr.searchShort')}
              value={query}
              onChange={setQuery}
            />
            <Toggle
              size="sm"
              variant="outline"
              pressed={filters.author === AUTHOR_ME}
              onPressedChange={(on) => changeFilters({ ...filters, author: on ? AUTHOR_ME : '' })}
              tooltip={status?.viewerLogin ? `${actText.mineHint} · ${status.viewerLogin}` : actText.mineHint}
              data-testid="gh-pr-mine"
            >
              <UserRound size={14} aria-hidden />
              {actText.mine}
            </Toggle>
            <Button
              ref={filterPop.anchorRef}
              size="sm"
              variant={activeCount ? 'secondary' : 'ghost'}
              icon={<ListFilter size={14} aria-hidden />}
              aria-expanded={filterPop.open}
              aria-haspopup="dialog"
              data-testid="gh-pr-filter-open"
              onPress={filterPop.toggle}
            >
              {activeCount ? actText.filtersActive(activeCount) : actText.filters}
            </Button>
            <Popover open={filterPop.open} onOpenChange={filterPop.onOpenChange}>
              <PopoverPopup anchor={filterPop.anchorRef} align="end" className="gh-pr-filter-pop" aria-label={actText.filters} testId="gh-pr-filter-pop">
                <FilterPanel cwd={cwd} viewer={status?.viewerLogin ?? ''} filters={filters} onChange={changeFilters} text={actText} />
              </PopoverPopup>
            </Popover>
            <Select<{ id: PrSortKey }>
              size="sm"
              aria-label={actText.sort}
              className="gh-pr-sort"
              selectedKey={filters.sort}
              onSelectionChange={(key) => key != null && changeFilters({ ...filters, sort: String(key) as PrSortKey })}
              data-testid="gh-pr-sort"
            >
              {SORT_KEYS.map((key) => (
                <ListBoxItem key={key} id={key} textValue={actText.sortOptions[key]}>
                  {actText.sortOptions[key]}
                </ListBoxItem>
              ))}
            </Select>
            <IconButton
              size="sm"
              variant="ghost"
              aria-label={filters.direction === 'desc' ? actText.descending : actText.ascending}
              onPress={() => changeFilters({ ...filters, direction: filters.direction === 'desc' ? 'asc' : 'desc' })}
              data-testid="gh-pr-direction"
            >
              {filters.direction === 'desc' ? <ArrowDownWideNarrow size={14} aria-hidden /> : <ArrowUpNarrowWide size={14} aria-hidden />}
            </IconButton>
          </div>
          {listError ? (
            <Notice
              tone="fail"
              compact
              data-testid="gh-pr-list-error"
              action={
                <Button size="xs" variant="ghost" isPending={listLoading} onPress={reload} data-testid="gh-pr-list-retry">
                  {allText.result.retry}
                </Button>
              }
            >
              {t('github.pr.listFailed', { msg: listError })}
            </Notice>
          ) : null}
          {listLoading && !rows.length ? (
            <div className="gh-pr-list__skeleton" aria-busy="true" aria-label={t('github.pr.loading')} data-testid="gh-pr-list-skeleton">
              {[0, 1, 2, 3, 4].map((index) => (
                <div key={index} className="gh-pr-list__skeleton-row">
                  <Skeleton width={`${78 - index * 7}%`} />
                  <Skeleton width={`${52 - index * 4}%`} />
                </div>
              ))}
            </div>
          ) : null}
          {!listLoading && !listError && !shown.length ? (
            <EmptyState
              size="sm"
              className="gh-pr-empty"
              data-testid="gh-pr-empty"
              title={emptyTitle}
              description={status?.repo?.nameWithOwner}
              action={
                narrowed ? (
                  <Button size="sm" onPress={clearNarrowing} data-testid="gh-pr-empty-clear">
                    {actText.reset}
                  </Button>
                ) : undefined
              }
            />
          ) : null}
          <ul className="gh-pr-list">
            {shown.map((row) => {
              const review = reviewBadge(row.reviewDecision, actText)
              return (
                <li key={row.number} className="gh-pr-list__item">
                  <button
                    type="button"
                    className="gh-pr-row"
                    aria-label={`#${row.number} ${row.title}`}
                    title={row.labels.length ? row.labels.join(' · ') : undefined}
                    onClick={() => openPanelSurface(pullRequestSurface(row.number, { title: row.title, state: row.state }))}
                    data-testid={`gh-pr-row-${row.number}`}
                  >
                    <span className="gh-pr-row__top">
                      <span className="gh-pr-row__num">#{row.number}</span>
                      <span className="gh-pr-row__title">{row.title}</span>
                      {row.state !== 'open' ? <Badge tone={stateTone(row.state)}>{stateText(row.state)}</Badge> : row.conflicting ? <Badge tone="fail" data-testid={`gh-pr-conflict-${row.number}`}>{actText.conflicting}</Badge> : null}
                      {review ? <Badge tone={review.tone}>{review.label}</Badge> : null}
                    </span>
                    <span className="gh-pr-row__meta">
                      <span className="gh-pr-row__author">{row.author}</span>
                      <span className="gh-pr-row__branches ui-num" title={`${row.head} → ${row.base}`}>
                        <MiddleTruncate className="gh-pr-row__branch" value={row.head} showTitle={false} />
                      </span>
                      {row.checks.total ? (
                        <span className="gh-pr-row__check" data-state={checkDot(row.checks)} aria-label={checkText(row.checks)}>
                          <CheckGlyph state={checkDot(row.checks)} />
                          <span className="ui-num">{row.checks.passed}/{row.checks.total}</span>
                        </span>
                      ) : null}
                      <DiffStat added={row.additions} removed={row.deletions} hideZero />
                      <span className="gh-pr-row__time">{when(row.updatedAt)}</span>
                    </span>
                  </button>
                </li>
              )
            })}
            {hasMore || (listLoading && rows.length) ? (
              <li className="gh-pr-list__more">
                <Button size="sm" variant="ghost" isPending={listLoading} isDisabled={listLoading || !hasMore} onPress={() => setPage((value) => value + 1)} data-testid="gh-pr-load-more">
                  {listLoading ? actText.loadingMore : actText.loadMore}
                </Button>
                <span className="gh-pr-list__count ui-meta-text">{actText.shown(rows.length)}</span>
              </li>
            ) : null}
          </ul>
        </>
      ) : (
        content()
      )}
    </div>
  )
}

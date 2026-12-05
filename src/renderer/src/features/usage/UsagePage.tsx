import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react'
import { useI18n, useT, type MessageKey } from '../../i18n'
import { compactNumber, shareText, useMoney, useUsageStatsState } from './UsageOverview'
import { tokenBreakdownOf, type UsageRange, type UsageStatsView } from '../../../../shared/usage-stats'
import type { GithubAccountStatus } from '../../../../shared/github'
import type { ModelInfo } from '../../../../shared/ipc'
import { renderUsageToggle } from '../../patterns/UsagePattern'
import { providerFavicon } from '../../patterns/provider-favicon'
import { useStore } from '../../state/store'
import { AreaChart, Avatar, Button, Notice } from '../../ui'
import { settingsText } from '../settings/settings-text'
import { peakHourText, type UsageDimension } from '../settings/usage/usage-model'
import { providerOf, tokenMillions, usageChartData, usageDayRows, usageModelRows } from './usage-page-data'
import { contributionGrid, hourProfile, recentWeeks, usageStreaks, weeksThatFit, type DayPeriod } from './profile-data'
import { fill, profileText, type ProfileText } from './profile-text'
import { UsageCurrency } from './UsageCurrency'
import './usage-page.css'

const GROUP_KEYS = new Set(['openai-codex', 'anthropic', 'google'])
const PALETTE = 4
const EMPTY_HEAT: UsageStatsView['heat'] = []
const EMPTY_ENTRIES: UsageStatsView['models'] = []
const EMPTY_MODELS: readonly ModelInfo[] = []
const HEAT_WEEKS = 53
// Keep in sync with --cell-gap in usage-page.css.
const HEAT_GAP = 3
const HEAT_MIN_CELL = 9
const UsageChart = memo(AreaChart)

type TrendMetric = 'tokens' | 'cost'

const PERIOD_LABEL: Record<DayPeriod, keyof ProfileText> = {
  night: 'periodNight',
  morning: 'periodMorning',
  afternoon: 'periodAfternoon',
  evening: 'periodEvening'
}

function useGithubAccount(): GithubAccountStatus | null {
  const [account, setAccount] = useState<GithubAccountStatus | null>(null)
  useEffect(() => {
    let alive = true
    void window.yan.github.account()
      .then((next) => { if (alive) setAccount(next.authed ? next : null) })
      .catch(() => { if (alive) setAccount(null) })
    return () => {
      alive = false
    }
  }, [])
  return account
}

function useElementWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const observer = new ResizeObserver((items) => setWidth(items[0]?.contentRect.width ?? 0))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

export function UsagePage() {
  const { lang } = useI18n()
  const t = useT()
  const text = settingsText(lang)
  const own = profileText(lang)
  const authProviders = useStore((s) => s.authProviders)
  const loadAuthProviders = useStore((s) => s.loadAuthProviders)
  const profileName = useStore((s) => s.settings?.profile?.name)
  const github = useGithubAccount()
  useEffect(() => {
    if (useStore.getState().authProviders.length === 0) void loadAuthProviders()
  }, [loadAuthProviders])
  const [range, setRange] = useState<UsageRange>('all')
  const [dimension, setDimension] = useState<UsageDimension>('model')
  const [metric, setMetric] = useState<TrendMetric>('tokens')
  const { stats, failed, retry } = useUsageStatsState(range)
  const entries = stats?.models ?? EMPTY_ENTRIES
  const heat = stats?.heat ?? EMPTY_HEAT
  const showModels = dimension === 'model' && entries.length > 0
  const models = useStore((s) => entries.length > 0 ? s.models : EMPTY_MODELS)
  const money = useMoney()
  const split = stats ? tokenBreakdownOf(stats) : null
  const hasCost = !!stats && stats.cost > 0 && heat.some((day) => (day.cost ?? 0) > 0)
  const shownMetric: TrendMetric = hasCost ? metric : 'tokens'

  const { points: chartPoints, axisLabels } = useMemo(
    () => usageChartData(heat, range, shownMetric === 'cost' ? money : undefined),
    [heat, range, shownMetric, money]
  )
  const formatTrend = useMemo(() => shownMetric === 'cost' ? (cents: number) => money(cents / 100, true) : tokenMillions, [shownMetric, money])
  const streaks = useMemo(() => usageStreaks(heat), [heat])
  const grid = useMemo(() => contributionGrid(heat), [heat])
  const hours = useMemo(() => hourProfile(stats?.hours), [stats?.hours])
  const [cellsRef, cellsWidth] = useElementWidth<HTMLDivElement>()
  const weekCount = Math.min(HEAT_WEEKS, weeksThatFit(cellsWidth, HEAT_MIN_CELL, HEAT_GAP) || HEAT_WEEKS)
  const shownGrid = useMemo(() => recentWeeks(grid, weekCount), [grid, weekCount])
  const heatDays = useMemo(() => new Map(heat.map((day) => [day.date, day])), [heat])
  const [heatTip, setHeatTip] = useState<{ date: string; x: number; y: number; shift: number } | null>(null)
  // One shared readout instead of per-cell tooltips: ~370 cells would each mount a trigger. The shift
  // slides the box from left- to right-anchored across the grid so edge cells never push it out.
  const pointHeat = (event: PointerEvent<HTMLDivElement>): void => {
    const cell = (event.target as HTMLElement).closest<HTMLElement>('i[data-date]')
    const frameEl = event.currentTarget.parentElement
    if (!cell || !frameEl) {
      setHeatTip(null)
      return
    }
    const date = cell.dataset.date ?? ''
    const cells = event.currentTarget.getBoundingClientRect()
    const frame = frameEl.getBoundingClientRect()
    const rect = cell.getBoundingClientRect()
    const room = cells.width - rect.width
    const shift = room > 0 ? Math.min(1, Math.max(0, (rect.left - cells.left) / room)) : 0
    setHeatTip((prev) => prev?.date === date ? prev : {
      date,
      x: rect.left + shift * rect.width - frame.left,
      y: rect.top - frame.top,
      shift
    })
  }

  const providers = useMemo(() => {
    const order: string[] = []
    const totals = new Map<string, { tokens: number; cost: number }>()
    for (const model of entries) {
      const provider = providerOf(model.sources)
      if (!totals.has(provider)) order.push(provider)
      const entry = totals.get(provider) ?? { tokens: 0, cost: 0 }
      entry.tokens += model.tokens
      entry.cost += model.cost
      totals.set(provider, entry)
    }
    const listed = order.map((provider) => ({ provider, ...totals.get(provider)! })).sort((a, b) => b.tokens - a.tokens)
    const rest = Math.max(0, (stats?.tokens ?? 0) - listed.reduce((sum, item) => sum + item.tokens, 0))
    return { listed, rest }
  }, [entries, stats?.tokens])
  const providerTone = (provider: string): number => Math.max(0, providers.listed.findIndex((item) => item.provider === provider)) % PALETTE + 1
  const providerName = (provider: string): string =>
    !provider ? own.other : GROUP_KEYS.has(provider) ? t(`quota.group.${provider}` as MessageKey) : authProviders.find((info) => info.id === provider)?.name?.trim() || provider
  const shareTotal = providers.listed.reduce((sum, item) => sum + item.tokens, 0) + providers.rest

  const allModelRows = useMemo(() => entries.length ? usageModelRows(entries, models) : [], [entries, models])
  const modelRows = showModels ? allModelRows : []
  const dayRows = useMemo(() => usageDayRows(heat, range), [heat, range])
  const rows = dimension === 'day' ? dayRows : modelRows

  const name = profileName?.trim() || github?.login || stats?.userName?.trim() || own.localUser
  const systemUser = stats?.userName?.trim()
  const favorite = allModelRows[0]?.label
  const accounts = authProviders.filter((info) => info.status === 'ready')
  const subShare = stats && split && stats.tokens > 0 && split.subagents > 0 ? split.subagents / stats.tokens : 0
  const splitTitle = stats && split
    ? [`${own.mainSessions} ${split.main.toLocaleString()}`, `${own.subagents} ${split.subagents.toLocaleString()}`].join(' · ')
    : undefined

  const totals: Array<{ key: string; label: string; value: string; meta?: string; title?: string }> = [
    {
      key: 'tokens',
      label: 'Token',
      value: stats ? compactNumber(stats.tokens) : '—',
      meta: stats ? [stats.cost > 0 ? money(stats.cost) : '', subShare > 0 ? fill(own.subagentShare, { share: shareText(subShare) }) : ''].filter(Boolean).join(' · ') : undefined,
      title: splitTitle ? `${t('usage.tokensHint')}\n${splitTitle}` : t('usage.tokensHint')
    },
    { key: 'messages', label: t('usage.messages'), value: stats ? compactNumber(stats.messages) : '—', meta: stats ? `${stats.sessions.toLocaleString()} ${t('usage.sessions')}` : undefined },
    { key: 'days', label: t('usage.activeDays'), value: stats?.activeDays.toString() ?? '—' },
    { key: 'streak', label: own.streak, value: stats ? fill(own.streakDays, { n: streaks.current }) : '—', meta: stats ? fill(own.streakLongest, { n: streaks.longest }) : undefined }
  ]

  const monthNames = own.months.split(',')
  const weekdayNames = own.weekdays.split(',')
  const today = heat.length ? heat[heat.length - 1].date : ''
  const activityNote = stats ? fill(own.activitySummary, { days: streaks.activeDays }) : ''
  const tipDay = heatTip ? heatDays.get(heatTip.date) ?? null : null

  return (
    <div className="usage-page profile-page" data-testid="usage-details" aria-busy={!stats && !failed}>
      <header className="profile-head profile-rise" style={{ '--i': 0 } as CSSProperties} data-testid="profile-identity">
        <div className="profile-head-top">
          <span className="profile-head-avatar">
            <Avatar name={name} src={github?.avatarUrl} />
          </span>
          <div className="profile-head-text">
            <h1 className="profile-head-name" title={name}>{name}</h1>
            <ul className="profile-head-meta" aria-label={own.identity}>
              {github?.login ? <li><span className="profile-head-key">GitHub</span> @{github.login}</li> : <li data-muted="true">{own.githubOff}</li>}
              {systemUser && systemUser !== name ? <li><span className="profile-head-key">{own.systemUser}</span> {systemUser}</li> : null}
              {favorite ? <li title={favorite}><span className="profile-head-key">{own.favoriteModel}</span> {favorite}</li> : null}
            </ul>
            {accounts.length ? (
              <ul className="profile-head-accounts" aria-label={own.accounts}>
                {accounts.map((info) => {
                  const icon = providerFavicon(info.id)
                  return (
                    <li key={info.id} className="profile-account" title={`${info.id} · ${info.kind === 'subscription' ? own.subscription : own.apiKey}`}>
                      {icon ? <img src={icon} alt="" aria-hidden="true" /> : <i aria-hidden="true" />}
                      <span>{info.name?.trim() || info.id}</span>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="profile-head-accounts" data-muted="true">{own.accountsNone}</p>
            )}
          </div>
          <div className="usage-page-head">
            {renderUsageToggle({ kind: 'range', value: range, label: t('usage.range'), options: [{ value: '7d', label: t('usage.days', { n: 7 }) }, { value: '30d', label: t('usage.days', { n: 30 }) }, { value: 'all', label: t('usage.all') }], onChange: (value) => setRange(value as UsageRange) })}
          </div>
        </div>

        <dl className="usage-page-totals">
          {totals.map((item) => (
            <div key={item.key} className="profile-stat" data-stat={item.key} title={item.title}>
              <dt>{item.label}</dt>
              <dd className="profile-stat-value ui-num" data-testid={item.key === 'tokens' ? 'usage-page-tokens' : undefined}>{item.value}</dd>
              <dd className="profile-stat-meta ui-meta-num">{item.meta || '\u00a0'}</dd>
            </div>
          ))}
        </dl>
      </header>

      {failed && !stats ? (
        <Notice className="usage-page-error" tone="fail" action={<Button size="sm" variant="secondary" onPress={retry}>{t('usage.retry')}</Button>} data-testid="usage-page-error">
          {t('usage.loadFailed')}
        </Notice>
      ) : null}

      <section className="profile-section usage-page-chart profile-rise" style={{ '--i': 1 } as CSSProperties}>
        <div className="profile-section-head">
          <h2>{shownMetric === 'cost' ? own.dailyCost : own.dailyTokens}</h2>
          {hasCost ? renderUsageToggle({ kind: 'range', value: shownMetric, label: own.trendMetric, options: [{ value: 'tokens', label: 'Token' }, { value: 'cost', label: t('usage.cost') }], onChange: (value) => setMetric(value as TrendMetric), testId: 'profile-trend-metric' }) : null}
        </div>
        <UsageChart points={chartPoints} formatValue={formatTrend} axisLabels={axisLabels} aria-label={shownMetric === 'cost' ? own.dailyCost : own.dailyTokens} />
      </section>

      <section className="profile-section profile-heat profile-rise" style={{ '--i': 2 } as CSSProperties} data-testid="profile-activity">
        <div className="profile-section-head">
          <h2>{own.activity}</h2>
        </div>
        {stats && streaks.activeDays === 0 ? <p className="usage-page-note">{own.activityNone}</p> : null}
        <div className="profile-heat-grid" style={{ '--weeks': Math.max(1, shownGrid.weeks.length || weekCount) } as CSSProperties} data-weeks={shownGrid.weeks.length}>
          <div className="profile-heat-months" aria-hidden="true">
            {shownGrid.months.map((item) => <span key={`${item.col}-${item.month}`} style={{ gridColumnStart: item.col + 1 }}>{monthNames[item.month]}</span>)}
          </div>
          <div className="profile-heat-days" aria-hidden="true">
            {weekdayNames.map((label, i) => <span key={i}>{label}</span>)}
          </div>
          <div
            className="profile-heat-cells"
            ref={cellsRef}
            role="img"
            aria-label={activityNote ? `${own.activity} · ${activityNote}` : own.activity}
            onPointerMove={pointHeat}
            onPointerLeave={() => setHeatTip(null)}
          >
            {stats
              ? shownGrid.weeks.flat().map((cell) => (
                  <i
                    key={cell.date}
                    data-date={cell.date}
                    data-level={cell.level}
                    data-today={cell.date === today ? 'true' : undefined}
                    data-active={heatTip?.date === cell.date ? 'true' : undefined}
                  />
                ))
              : Array.from({ length: weekCount * 7 }, (_, i) => <i key={i} data-level={0} />)}
          </div>
          {tipDay ? (
            <span
              className="profile-heat-tip ui-tip-surface"
              style={{ '--tip-x': `${heatTip!.x}px`, '--tip-y': `${heatTip!.y}px`, '--tip-shift': `${-heatTip!.shift * 100}%` } as CSSProperties}
              aria-hidden="true"
              data-testid="profile-heat-tip"
            >
              <b>{tipDay.date}{tipDay.date === today ? ` · ${own.today}` : ''}</b>
              <span className="ui-meta-num">
                {tipDay.tokens > 0 || (tipDay.messages ?? 0) > 0
                  ? [
                      fill(own.cellTitle, { tokens: tokenMillions(tipDay.tokens) }),
                      tipDay.messages ? fill(own.cellMessages, { n: tipDay.messages.toLocaleString() }) : '',
                      (tipDay.cost ?? 0) > 0 ? money(tipDay.cost ?? 0) : ''
                    ].filter(Boolean).join(' · ')
                  : own.cellEmpty}
              </span>
            </span>
          ) : null}
        </div>
        <div className="profile-heat-foot">
          <div className="profile-hours" data-testid="profile-hours">
            <span className="profile-hours-label">{own.hours}</span>
            {hours ? (
              <>
                <div className="profile-hours-bars" role="img" aria-label={`${own.hours} · ${fill(own.hoursPeak, { hour: peakHourText(hours.peak) ?? '' })}`}>
                  {hours.bars.map((bar) => (
                    <span
                      key={bar.hour}
                      className="profile-hours-bar"
                      data-peak={bar.hour === hours.peak ? 'true' : undefined}
                      data-period={bar.hour < 6 ? 'night' : bar.hour < 12 ? 'morning' : bar.hour < 18 ? 'afternoon' : 'evening'}
                      style={{ '--h': bar.hour, '--ratio': bar.ratio } as CSSProperties}
                      title={fill(own.hoursTitle, { hour: peakHourText(bar.hour) ?? '', n: bar.value.toLocaleString() })}
                    >
                      <i />
                    </span>
                  ))}
                </div>
                <span className="profile-hours-note ui-meta-num">
                  {[fill(own.hoursPeak, { hour: peakHourText(hours.peak) ?? '' }), fill(own.periodShare, { period: own[PERIOD_LABEL[hours.period]], share: shareText(hours.periodShare) })].join(' · ')}
                </span>
              </>
            ) : stats ? <span className="profile-hours-note">{own.hoursNone}</span> : null}
          </div>
          <div className="profile-heat-legend" aria-hidden="true">
            <span>{own.activityLess}</span>
            {[0, 1, 2, 3, 4].map((level) => <i key={level} data-level={level} />)}
            <span>{own.activityMore}</span>
          </div>
        </div>
      </section>

      <section className="profile-section usage-page-breakdown profile-rise" style={{ '--i': 3 } as CSSProperties} data-testid="v3-usage-breakdown" data-dimension={dimension}>
        <div className="profile-section-head usage-page-controls">
          <h2>{text.groupUsageBreakdown}</h2>
          {renderUsageToggle({ kind: 'range', value: dimension, label: text.usageDimension, options: [{ value: 'model', label: text.usageByModel }, { value: 'day', label: text.usageByDay }], onChange: (value) => setDimension(value as UsageDimension) })}
        </div>
        {dimension === 'model' && providers.listed.length ? (
          <div className="usage-page-providers" aria-label={own.byProvider}>
            <div className="usage-page-share" aria-hidden="true">
              {providers.listed.map((item) => <i key={item.provider} style={{ flexGrow: item.tokens, '--tone': `var(--data-${providerTone(item.provider)})` } as CSSProperties} />)}
              {providers.rest > 0 ? <i style={{ flexGrow: providers.rest, '--tone': 'var(--line2)' } as CSSProperties} /> : null}
            </div>
            <ul className="usage-page-legend">
              {providers.listed.map((item) => (
                <li
                  key={item.provider}
                  style={{ '--tone': `var(--data-${providerTone(item.provider)})` } as CSSProperties}
                  title={[compactNumber(item.tokens), item.cost > 0 ? money(item.cost) : ''].filter(Boolean).join(' · ')}
                >
                  <i aria-hidden="true" />
                  <span>{providerName(item.provider)}</span>
                  <b className="ui-meta-num">{shareTotal > 0 ? shareText(item.tokens / shareTotal) : compactNumber(item.tokens)}</b>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {dimension === 'day' && range === 'all' ? <p className="usage-page-note">{text.usageDailyCap}</p> : null}
        {stats && rows.length === 0 ? <p className="usage-page-note">{dimension === 'day' ? text.usageNoDays : text.usageNoModels}</p> : null}
        {rows.length ? (
          <ol className="usage-page-rows" role="table" aria-label={text.groupUsageBreakdown}>
            <li className="usage-page-row" data-head="1" role="row">
              <span role="columnheader">#</span>
              <span role="columnheader">{dimension === 'day' ? text.usageByDay : text.usageByModel}</span>
              {dimension === 'day' ? null : <span role="columnheader">{t('usage.cost')}</span>}
              <span role="columnheader">%</span>
              <span role="columnheader">Token</span>
            </li>
            {rows.map((row, i) => {
              const icon = row.provider ? providerFavicon(row.provider) : null
              return (
                <li key={row.key} className="usage-page-row" role="row" title={row.title || row.key} style={{ '--tone': row.provider === null ? 'var(--fg3)' : `var(--data-${providerTone(row.provider)})` } as CSSProperties}>
                  <span className="ui-meta-num" role="cell">{i + 1}</span>
                  <span className="usage-page-row-name" role="cell">
                    <span className="usage-page-row-label">
                      {icon ? <img src={icon} alt="" aria-hidden="true" /> : dimension === 'day' ? null : <i className="usage-page-row-icon" aria-hidden="true" />}
                      <span>{row.label}</span>
                    </span>
                    <span className="usage-page-row-bar" style={{ width: `${Math.max(2, row.ratio * 100)}%` }} aria-hidden="true" />
                  </span>
                  {dimension === 'day' ? null : <span className="ui-num" role="cell">{row.cost != null && (row.cost > 0 || row.free) ? money(row.cost) : '—'}</span>}
                  <span className="ui-meta-num" role="cell">{row.value > 0 ? shareText(row.share) : ''}</span>
                  <span className="ui-num" role="cell">{compactNumber(row.value)}</span>
                </li>
              )
            })}
          </ol>
        ) : null}
        <p className="usage-page-note usage-page-footnote">{text.usageNote}</p>
      </section>

      <div className="profile-section profile-rise" style={{ '--i': 4 } as CSSProperties}>
        <UsageCurrency text={text} />
      </div>
    </div>
  )
}

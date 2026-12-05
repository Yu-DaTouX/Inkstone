import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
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
import { providerOf, usageChartData, usageDayRows, usageModelRows } from './usage-page-data'
import { contributionGrid, hourProfile, usageStreaks, type DayPeriod } from './profile-data'
import { fill, profileText, type ProfileText } from './profile-text'
import { UsageCurrency } from './UsageCurrency'
import './usage-page.css'

const GROUP_KEYS = new Set(['openai-codex', 'anthropic', 'google'])
const PALETTE = 4
const EMPTY_HEAT: UsageStatsView['heat'] = []
const EMPTY_ENTRIES: UsageStatsView['models'] = []
const EMPTY_MODELS: readonly ModelInfo[] = []
const PLACEHOLDER_CELLS = 53 * 7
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
  const costSplit = stats?.costBreakdown ?? null
  const hasCost = !!stats && stats.cost > 0 && heat.some((day) => (day.cost ?? 0) > 0)
  const shownMetric: TrendMetric = hasCost ? metric : 'tokens'

  const { points: chartPoints, axisLabels } = useMemo(
    () => usageChartData(heat, range, shownMetric === 'cost' ? money : undefined),
    [heat, range, shownMetric, money]
  )
  const formatTrend = useMemo(() => shownMetric === 'cost' ? (cents: number) => money(cents / 100, true) : compactNumber, [shownMetric, money])
  const streaks = useMemo(() => usageStreaks(heat), [heat])
  const grid = useMemo(() => contributionGrid(heat), [heat])
  const hours = useMemo(() => hourProfile(stats?.hours), [stats?.hours])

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

  const totals: Array<{ label: string; value: string; meta?: string }> = [
    { label: t('usage.messages'), value: stats ? compactNumber(stats.messages) : '—', meta: stats ? `${stats.sessions.toLocaleString()} ${t('usage.sessions')}` : undefined },
    { label: t('usage.activeDays'), value: stats?.activeDays.toString() ?? '—' },
    { label: own.streak, value: stats ? fill(own.streakDays, { n: streaks.current }) : '—', meta: stats ? fill(own.streakLongest, { n: streaks.longest }) : undefined },
    { label: t('usage.models'), value: stats ? String(stats.models.length) : '—', meta: favorite }
  ]

  const heatRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const box = heatRef.current
    if (box) box.scrollLeft = box.scrollWidth
  }, [grid])
  const monthNames = own.months.split(',')
  const weekdayNames = own.weekdays.split(',')
  const today = heat.length ? heat[heat.length - 1].date : ''

  return (
    <div className="usage-page profile-page" data-testid="usage-details" aria-busy={!stats && !failed}>
      <header className="profile-id profile-rise" style={{ '--i': 0 } as CSSProperties} data-testid="profile-identity">
        <div className="profile-id-main">
          <span className="profile-id-avatar">
            <Avatar name={name} src={github?.avatarUrl} />
          </span>
          <div className="profile-id-text">
            <h1 className="profile-id-name" title={name}>{name}</h1>
            <ul className="profile-id-meta" aria-label={own.identity}>
              {github?.login ? (
                <li className="profile-chip" data-kind="github"><b>{own.github}</b><span>@{github.login}</span></li>
              ) : (
                <li className="profile-chip" data-muted="true">{own.githubOff}</li>
              )}
              {systemUser && systemUser !== name ? <li className="profile-chip"><b>{own.systemUser}</b><span>{systemUser}</span></li> : null}
              {favorite ? <li className="profile-chip" data-kind="model">{fill(own.favoriteModel, { name: favorite })}</li> : null}
            </ul>
          </div>
        </div>
        <div className="profile-accounts">
          <span className="profile-label">{own.accounts}</span>
          {accounts.length ? (
            <ul>
              {accounts.map((info) => {
                const icon = providerFavicon(info.id)
                return (
                  <li key={info.id} className="profile-account" title={info.id}>
                    {icon ? <img src={icon} alt="" aria-hidden="true" /> : <i aria-hidden="true" />}
                    <span>{info.name?.trim() || info.id}</span>
                    <small>{info.kind === 'subscription' ? own.subscription : own.apiKey}</small>
                  </li>
                )
              })}
            </ul>
          ) : (
            <span className="profile-muted">{own.accountsNone}</span>
          )}
        </div>
      </header>

      <div className="usage-page-head profile-toolbar profile-rise" style={{ '--i': 1 } as CSSProperties}>
        <h2>{own.overview}</h2>
        {renderUsageToggle({ kind: 'range', value: range, label: t('usage.range'), options: [{ value: '7d', label: t('usage.days', { n: 7 }) }, { value: '30d', label: t('usage.days', { n: 30 }) }, { value: 'all', label: t('usage.all') }], onChange: (value) => setRange(value as UsageRange) })}
      </div>

      {failed && !stats ? (
        <Notice className="usage-page-error" tone="fail" action={<Button size="sm" variant="secondary" onPress={retry}>{t('usage.retry')}</Button>} data-testid="usage-page-error">
          {t('usage.loadFailed')}
        </Notice>
      ) : null}

      <section className="profile-card usage-page-hero profile-rise" style={{ '--i': 2 } as CSSProperties}>
        <div className="usage-page-total">
          <span className="profile-label">{own.totalTokens}</span>
          <span className="usage-page-total-num ui-num" title={t('usage.tokensHint')} data-testid="usage-page-tokens">{stats ? compactNumber(stats.tokens) : '—'}</span>
          <span className="usage-page-total-sub ui-meta-num">
            {stats ? [`${stats.sessions.toLocaleString()} ${t('usage.sessions')}`, stats.cost > 0 ? money(stats.cost) : ''].filter(Boolean).join(' · ') : '—'}
          </span>
          {split ? (
            <ul className="usage-page-split">
              {([['main', own.mainSessions, split.main, costSplit?.main ?? 0], ['subagents', own.subagents, split.subagents, costSplit?.subagents ?? 0]] as const).map(([key, label, tokens, cost]) => (
                <li key={key} data-part={key}>
                  <span className="usage-page-dot" aria-hidden="true" />
                  <span className="usage-page-split-name">{label}</span>
                  <span className="usage-page-split-val ui-num">{compactNumber(tokens)}</span>
                  <span className="usage-page-split-meter" aria-hidden="true"><i style={{ width: `${stats && stats.tokens > 0 ? (tokens / stats.tokens) * 100 : 0}%` }} /></span>
                  <span className="usage-page-split-meta ui-meta-num">
                    {[stats && stats.tokens > 0 ? shareText(tokens / stats.tokens) : '', cost > 0 ? money(cost) : ''].filter(Boolean).join(' · ')}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="usage-page-chart">
          <div className="profile-card-head">
            <h2>{shownMetric === 'cost' ? own.dailyCost : own.dailyTokens}</h2>
            {hasCost ? renderUsageToggle({ kind: 'range', value: shownMetric, label: own.trendMetric, options: [{ value: 'tokens', label: 'Token' }, { value: 'cost', label: t('usage.cost') }], onChange: (value) => setMetric(value as TrendMetric), testId: 'profile-trend-metric' }) : null}
          </div>
          <UsageChart points={chartPoints} formatValue={formatTrend} axisLabels={axisLabels} aria-label={shownMetric === 'cost' ? own.dailyCost : own.dailyTokens} />
        </div>
      </section>

      <dl className="usage-page-totals profile-rise" style={{ '--i': 3 } as CSSProperties}>
        {totals.map((item) => (
          <div key={item.label} className="profile-tile">
            <dt>{item.label}</dt>
            <dd className="ui-num">{item.value}</dd>
            {item.meta ? <dd className="profile-tile-meta" title={item.meta}>{item.meta}</dd> : null}
          </div>
        ))}
      </dl>

      <section className="profile-card profile-heat usage-page-heat profile-rise" style={{ '--i': 4 } as CSSProperties} data-testid="profile-activity">
        <div className="profile-card-head">
          <h2>{own.activity}</h2>
          {stats ? <span className="profile-card-note ui-meta-num">{fill(own.activitySummary, { days: streaks.activeDays, longest: streaks.longest })}</span> : null}
        </div>
        {stats && streaks.activeDays === 0 ? <p className="usage-page-note">{own.activityNone}</p> : null}
        <div className="profile-heat-scroll" ref={heatRef}>
          <div className="profile-heat-grid" style={{ '--weeks': Math.max(1, grid.weeks.length || 53) } as CSSProperties}>
            <div className="profile-heat-months" aria-hidden="true">
              {grid.months.map((item) => <span key={`${item.col}-${item.month}`} style={{ gridColumnStart: item.col + 1 }}>{monthNames[item.month]}</span>)}
            </div>
            <div className="profile-heat-days" aria-hidden="true">
              {weekdayNames.map((label, i) => <span key={i}>{label}</span>)}
            </div>
            <div className="profile-heat-cells" role="img" aria-label={stats ? `${own.activity} · ${fill(own.activitySummary, { days: streaks.activeDays, longest: streaks.longest })}` : own.activity}>
              {stats
                ? grid.weeks.flat().map((cell) => (
                    <i
                      key={cell.date}
                      data-level={cell.level}
                      data-today={cell.date === today ? 'true' : undefined}
                      title={cell.tokens > 0 ? fill(own.cellTitle, { date: cell.date, tokens: cell.tokens.toLocaleString() }) : fill(own.cellEmpty, { date: cell.date })}
                    />
                  ))
                : Array.from({ length: PLACEHOLDER_CELLS }, (_, i) => <i key={i} data-level={0} />)}
            </div>
          </div>
        </div>
        <div className="profile-heat-legend" aria-hidden="true">
          <span>{own.activityLess}</span>
          {[0, 1, 2, 3, 4].map((level) => <i key={level} data-level={level} />)}
          <span>{own.activityMore}</span>
        </div>
      </section>

      <div className="profile-split profile-rise" style={{ '--i': 5 } as CSSProperties}>
        <section className="profile-card profile-hours" data-testid="profile-hours">
          <div className="profile-card-head">
            <h2>{own.hours}</h2>
            {hours ? (
              <span className="profile-card-note ui-meta-num">
                {[fill(own.hoursPeak, { hour: peakHourText(hours.peak) ?? '' }), fill(own.periodShare, { period: own[PERIOD_LABEL[hours.period]], share: shareText(hours.periodShare) })].join(' · ')}
              </span>
            ) : stats ? <span className="profile-card-note">{text.usagePeakHour} {peakHourText(stats.peakHour) ?? text.usagePeakNone}</span> : null}
          </div>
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
              <div className="profile-hours-axis ui-meta-num" aria-hidden="true">
                <span>00</span><span>06</span><span>12</span><span>18</span><span>23</span>
              </div>
            </>
          ) : stats ? <p className="usage-page-note">{own.hoursNone}</p> : <div className="profile-hours-bars" aria-hidden="true" />}
        </section>

        {providers.listed.length ? (
          <section className="profile-card usage-page-providers">
            <div className="profile-card-head">
              <h2>{own.byProvider}</h2>
            </div>
            <div className="usage-page-share" aria-hidden="true">
              {providers.listed.map((item) => <i key={item.provider} style={{ flexGrow: item.tokens, '--tone': `var(--data-${providerTone(item.provider)})` } as CSSProperties} />)}
              {providers.rest > 0 ? <i style={{ flexGrow: providers.rest, '--tone': 'var(--line2)' } as CSSProperties} /> : null}
            </div>
            <ul className="usage-page-legend">
              {providers.listed.map((item) => {
                const icon = item.provider ? providerFavicon(item.provider) : null
                return (
                  <li key={item.provider} style={{ '--tone': `var(--data-${providerTone(item.provider)})` } as CSSProperties}>
                    <i aria-hidden="true" />
                    {icon ? <img src={icon} alt="" aria-hidden="true" /> : null}
                    <span>{providerName(item.provider)}</span>
                    <b className="ui-meta-num">{compactNumber(item.tokens)}</b>
                    <span className="ui-meta-num">{[shareTotal > 0 ? shareText(item.tokens / shareTotal) : '', item.cost > 0 ? money(item.cost) : ''].filter(Boolean).join(' · ')}</span>
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}
      </div>

      <section className="profile-card usage-page-breakdown profile-rise" style={{ '--i': 6 } as CSSProperties} data-testid="v3-usage-breakdown" data-dimension={dimension}>
        <div className="usage-page-controls">
          <h2>{text.groupUsageBreakdown}</h2>
          {renderUsageToggle({ kind: 'range', value: dimension, label: text.usageDimension, options: [{ value: 'model', label: text.usageByModel }, { value: 'day', label: text.usageByDay }], onChange: (value) => setDimension(value as UsageDimension) })}
        </div>
        <p className="usage-page-note">{text.usageNote}</p>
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
      </section>
      <UsageCurrency text={text} />
    </div>
  )
}

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react'
import { useI18n, useT, type MessageKey } from '../../i18n'
import { compactNumber, shareText, useMoney, useUsageStatsState } from './UsageOverview'
import { type UsageRange, type UsageStatsView } from '../../../../shared/usage-stats'
import type { MagpieResult, ModelInfo } from '../../../../shared/ipc'
import { renderUsageToggle } from '../../patterns/UsagePattern'
import { providerFavicon } from '../../patterns/provider-favicon'
import { useStore } from '../../state/store'
import { useUiV3 } from '../../state/ui-v3'
import { refreshGithubAccount, useGithubAccount } from '../../state/github-account'
import { Avatar, Button, Notice, Spinner } from '../../ui'
import { SwitchField } from '../../ui-coss/form-dialogs'
import { settingsText } from '../settings/settings-text'
import { peakHourText, usageModelName, type UsageDimension } from '../settings/usage/usage-model'
import { providerOf, tokenMillions, usageDayRows, usageModelRows } from './usage-page-data'
import { contributionGrid, hourProfile, recentWeeks, usageStreaks, weeksThatFit, type DayPeriod } from './profile-data'
import { fill, profileText, type ProfileText } from './profile-text'
import { CurrencyPicker, UsageCurrency } from './UsageCurrency'
import { cacheHitRate } from '../../../../shared/usage-stats'
import { CleanModelDialog, CleanOverview, type CleanMetric } from './CleanUsage'
import { ShareDialog } from './CleanShare'
import { recapText } from '../recap/recap-text'
import { Upload } from '../../ui/icons'
import './usage-page.css'
import './usage-styles.css'

const YearRecap = lazy(() => import('../recap/YearRecap').then((module) => ({ default: module.YearRecap })))
const GROUP_KEYS = new Set(['openai-codex', 'anthropic', 'google'])
const PALETTE = 4
const EMPTY_HEAT: UsageStatsView['heat'] = []
const EMPTY_ENTRIES: UsageStatsView['models'] = []
const EMPTY_MODELS: readonly ModelInfo[] = []
const HEAT_WEEKS = 53
// Keep in sync with --cell-gap in usage-page.css.
const HEAT_GAP = 3
const HEAT_MIN_CELL = 9


const PERIOD_LABEL: Record<DayPeriod, keyof ProfileText> = {
  night: 'periodNight',
  morning: 'periodMorning',
  afternoon: 'periodAfternoon',
  evening: 'periodEvening'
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
  useEffect(() => { refreshGithubAccount() }, [])
  useEffect(() => {
    if (useStore.getState().authProviders.length === 0) void loadAuthProviders()
  }, [loadAuthProviders])
  const [cleanMetric, setCleanMetric] = useState<CleanMetric>('tokens')
  const [detailKey, setDetailKey] = useState<string | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [recapOpen, setRecapOpen] = useState(false)
  const closeRecap = useCallback(() => setRecapOpen(false), [])
  const [magpie, setMagpie] = useState<MagpieResult | 'busy'>()
  const magpieOn = useStore((s) => s.settings?.magpieSync === true)
  const toggleMagpie = async (on: boolean) => {
    setMagpie('busy')
    let result: MagpieResult = 'failed'
    try { result = await window.yan.setMagpieSync(on) } catch { result = 'failed' }
    // 开没开成以主进程写下的为准
    const saved = await window.yan.getSettings().catch(() => null)
    useStore.setState((s) => saved && s.settings ? { settings: { ...s.settings, magpieSync: saved.magpieSync } } : {})
    setMagpie(result)
  }
  const [range, setRange] = useState<UsageRange>('all')
  // 分享弹窗里的范围只管弹窗，关掉回来主页不变
  const [shareRange, setShareRange] = useState<UsageRange>('all')
  const [dimension, setDimension] = useState<UsageDimension>('model')
  const { stats, failed, retry } = useUsageStatsState(range)
  const { stats: shareLoaded, failed: shareFailed, retry: retryShare } = useUsageStatsState(shareOpen ? shareRange : range)
  // 弹窗里换范围时新数据还没回来，先留着上一份，免得弹窗被卸掉重置
  const lastShare = useRef<typeof shareLoaded>(null)
  if (shareLoaded) lastShare.current = shareLoaded
  const shareStats = shareLoaded ?? lastShare.current ?? stats
  const entries = stats?.models ?? EMPTY_ENTRIES
  const heat = stats?.heat ?? EMPTY_HEAT
  const showModels = dimension === 'model' && entries.length > 0
  const models = useStore((s) => entries.length > 0 || shareOpen ? s.models : EMPTY_MODELS)
  const money = useMoney()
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
  const shareModelRows = useMemo(() => shareStats?.models.length ? usageModelRows(shareStats.models, models) : [], [shareStats, models])
  const subscribed = useMemo(() => new Set(authProviders.filter((info) => info.kind === 'subscription').map((info) => info.id)), [authProviders])
  const shareModelLabel = useCallback((key: string, source: string) => usageModelName({ key, sources: [source] }, models), [models])
  const modelRows = showModels ? allModelRows : []
  const dayRows = useMemo(() => usageDayRows(heat, range), [heat, range])
  const rows = dimension === 'day' ? dayRows : modelRows

  const name = profileName?.trim() || github?.login || stats?.userName?.trim() || own.localUser
  const rangeOptions = [{ value: '7d', label: t('usage.days', { n: 7 }) }, { value: '30d', label: t('usage.days', { n: 30 }) }, { value: 'all', label: t('usage.all') }]
  const rangeLabelOf = (value: UsageRange): string => value === '7d' ? own.shareLast7 : value === '30d' ? own.shareLast30 : own.shareAllTime
  const systemUser = stats?.userName?.trim()
  const favorite = allModelRows[0]?.label
  const accounts = authProviders.filter((info) => info.status === 'ready')

  const monthNames = own.months.split(',')
  const weekdayNames = own.weekdays.split(',')
  const today = heat.length ? heat[heat.length - 1].date : ''
  const activityNote = stats ? fill(own.activitySummary, { days: streaks.activeDays }) : ''
  const neverUsed = !!stats && stats.tokens === 0 && heat.every((day) => day.tokens === 0)
  const startChat = (): void => {
    useUiV3.getState().navigate({ name: 'chat' })
    void useStore.getState().newSession()
  }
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
            <span title={own.magpieHint}>
              <SwitchField checked={magpieOn} onChange={(on) => void toggleMagpie(on)} disabled={magpie === 'busy'} testId="usage-magpie">{own.magpie}</SwitchField>
            </span>
            {renderUsageToggle({ kind: 'range', value: range, label: t('usage.range'), options: rangeOptions, onChange: (value) => setRange(value as UsageRange) })}
            <Button variant="ghost" className="usage-share-open" onPress={() => setRecapOpen(true)} data-testid="usage-recap-open">{recapText(lang).open}</Button>
            <Button variant="ghost" className="usage-share-open" icon={<Upload />} isDisabled={!stats || neverUsed} onPress={() => { setShareRange(range); setShareOpen(true) }} data-testid="usage-share-open">{own.share}</Button>
          </div>
        </div>

      </header>

      {magpie && magpie !== 'busy' && magpie !== 'off' ? (
        <Notice tone={magpie === 'failed' || magpie === 'missing' ? 'fail' : 'info'} data-testid="usage-magpie-status">
          {magpie === 'missing' ? own.magpieMissing : magpie === 'running' ? own.magpieRunning : magpie === 'failed' ? own.magpieFailed : own.magpieStarted}
        </Notice>
      ) : null}

      {failed && !stats ? (
        <Notice className="usage-page-error" tone="fail" action={<Button size="sm" variant="secondary" onPress={retry}>{t('usage.retry')}</Button>} data-testid="usage-page-error">
          {t('usage.loadFailed')}
        </Notice>
      ) : null}

      {!stats && !failed ? (
        <section className="clean-overview usage-skeleton" aria-hidden="true" data-testid="usage-skeleton">
          <span className="usage-skeleton-bar" data-w="lg" />
          <span className="usage-skeleton-bar" data-w="sm" />
          <span className="usage-skeleton-block" />
        </section>
      ) : null}

      {neverUsed ? (
        <section className="usage-empty profile-rise" style={{ '--i': 1 } as CSSProperties} data-testid="usage-empty">
          <p>{own.emptyTitle}</p>
          <Button variant="primary" onPress={startChat} data-testid="usage-empty-start">{own.emptyStart}</Button>
        </section>
      ) : stats ? (
        <CleanOverview
          range={range}
          days={stats.days}
          parts={stats.parts}
          tokens={stats.tokens}
          cost={stats.cost}
          sessions={stats.sessions}
          providers={providers.listed}
          providerName={providerName}
          providerTone={(provider) => `var(--data-${providerTone(provider)})`}
          own={own}
          money={money}
          metric={cleanMetric}
          setMetric={setCleanMetric}
          currencyPicker={<CurrencyPicker text={text} />}
        />
      ) : null}

      <section className="profile-section profile-heat profile-rise" style={{ '--i': 3 } as CSSProperties} data-testid="profile-activity">
        <div className="profile-section-head">
          <h2>{own.activity}</h2>
          <span className="usage-page-note" data-testid="profile-activity-fixed">{own.activityFixed}</span>
        </div>
        {stats && streaks.activeDays === 0 ? <p className="usage-page-note">{own.activityNone}</p> : null}
        <div className="profile-heat-grid" style={{ '--weeks': Math.max(1, shownGrid.weeks.length || weekCount) } as CSSProperties} data-weeks={shownGrid.weeks.length} data-loading={stats ? undefined : ''}>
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

      <section className="profile-section usage-page-breakdown profile-rise" style={{ '--i': 4 } as CSSProperties} data-testid="v3-usage-breakdown" data-dimension={dimension}>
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
              {dimension === 'day' ? null : <span role="columnheader">{own.colCostEstimate}</span>}
              {dimension === 'day' ? null : <span role="columnheader">{own.colHitRate}</span>}
              {dimension === 'day' ? null : <span role="columnheader">{own.colOutput}</span>}
              {dimension === 'day' ? <span role="columnheader">%</span> : null}
              <span role="columnheader">Token</span>
            </li>
            {rows.map((row, i) => {
              const icon = row.provider ? providerFavicon(row.provider) : null
              return (
                <li key={row.key} className="usage-page-row" role="row" title={row.title || row.key} data-clickable={dimension === 'model' ? 'true' : undefined} onClick={dimension === 'model' ? () => setDetailKey(row.key) : undefined} style={{ '--tone': row.provider === null ? 'var(--fg3)' : `var(--data-${providerTone(row.provider)})` } as CSSProperties}>
                  <span className="ui-meta-num" role="cell">{i + 1}</span>
                  <span className="usage-page-row-name" role="cell">
                    <span className="usage-page-row-label">
                      {icon ? <img src={icon} alt="" aria-hidden="true" /> : dimension === 'day' ? null : <i className="usage-page-row-icon" aria-hidden="true" />}
                      <span title={row.label}>{row.label}</span>
                    </span>
                    <span className="usage-page-row-bar" style={{ width: `${Math.max(2, row.ratio * 100)}%` }} aria-hidden="true" />
                  </span>
                  {dimension === 'day' ? null : (
                    <span className="ui-num" role="cell">
                      {row.cost != null && (row.cost > 0 || row.free) ? `≈${money(row.cost)}` : '—'}
                      {row.provider && subscribed.has(row.provider) ? <em className="usage-page-sub" title={own.subscribedHint}>{own.subscribed}</em> : null}
                    </span>
                  )}
                  {dimension === 'day' ? null : <span className="ui-meta-num" role="cell">{(() => { const hit = cacheHitRate(entries.find((e) => e.key === row.key)?.parts); return hit === null ? '—' : shareText(hit) })()}</span>}
                  {dimension === 'day' ? null : <span className="ui-num" role="cell">{(() => { const p = entries.find((e) => e.key === row.key)?.parts; return p ? compactNumber(p.o) : '—' })()}</span>}
                  {dimension === 'day' ? <span className="ui-meta-num" role="cell">{row.value > 0 ? shareText(row.share) : ''}</span> : null}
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
      {recapOpen ? <Suspense fallback={null}><YearRecap onClose={closeRecap} /></Suspense> : null}
      {shareOpen && shareStats ? (
        <ShareDialog
          data={{
            name,
            login: github?.login ?? null,
            avatarUrl: github?.avatarUrl,
            rangeLabel: rangeLabelOf(shareStats.range),
            rangeKey: shareStats.range === 'all' ? 'all' : `last ${shareStats.range}`,
            tokens: shareStats.tokens,
            cost: shareStats.cost,
            savings: shareStats.parts?.sv ?? 0,
            sessions: shareStats.sessions,
            activeDays: shareStats.activeDays,
            hitRate: shareStats.parts ? cacheHitRate(shareStats.parts) : null,
            models: shareModelRows.map((row) => ({ key: row.key, label: row.label, tokens: row.value, cost: row.cost }))
          }}
          own={own}
          money={money}
          range={shareRange}
          rangeOptions={rangeOptions}
          rangeLabel={rangeLabelOf(shareStats.range)}
          placeholder={shareStats.range === shareRange ? null : shareFailed ? (
            <Notice tone="fail" action={<Button size="sm" variant="secondary" onPress={retryShare}>{t('usage.retry')}</Button>}>
              {t('usage.loadFailed')}
            </Notice>
          ) : <Spinner size="md" />}
          onRange={(value) => setShareRange(value as UsageRange)}
          onConnectGithub={() => {
            setShareOpen(false)
            useStore.getState().openSettings('github')
          }}
          days={shareStats.days}
          modelLabel={shareModelLabel}
          onClose={() => setShareOpen(false)}
        />
      ) : null}
      {detailKey ? (() => {
        const entry = entries.find((item) => item.key === detailKey)
        const row = allModelRows.find((item) => item.key === detailKey)
        if (!entry) return null
        const provider = providerOf(entry.sources)
        return (
          <CleanModelDialog
            entry={entry}
            name={row?.label ?? entry.key}
            providerName={providerName(provider)}
            tone={`var(--data-${providerTone(provider)})`}
            totalCost={stats?.cost ?? 0}
            days={stats?.days}
            own={own}
            money={money}
            metric={cleanMetric}
            onClose={() => setDetailKey(null)}
          />
        )
      })() : null}
    </div>
  )
}

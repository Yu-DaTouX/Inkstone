import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cacheHitRate, type TokenParts, type UsageDayDetail, type UsageModelShare, type UsageRange } from '../../../../shared/usage-stats'
import { computeTokenSavings } from '../../../../shared/token-savings'
import { renderUsageToggle } from '../../patterns/UsagePattern'
import { providerFavicon } from '../../patterns/provider-favicon'
import { CloseButton } from '../../ui'
import { compactNumber, shareText } from './usage-format'
import { fill, type ProfileText } from './profile-text'
import { RANGE_GRAINS, changeRatio, isPartial, overviewPeriods, previousValue, usagePeriods, type PeriodGrain, type UsagePeriod } from './token-periods'
import { providerOf, tokenMillions } from './usage-page-data'

type PartKey = 'cr' | 'i' | 'cw' | 'o'

// Token 的四个部分，环形图、柱子、图例和明细都按这个顺序和颜色。
const MIX_PARTS: ReadonlyArray<{ key: PartKey; cost: keyof TokenParts; label: keyof ProfileText }> = [
  { key: 'cr', cost: 'ccr', label: 'mixCacheRead' },
  { key: 'i', cost: 'ci', label: 'mixInput' },
  { key: 'cw', cost: 'ccw', label: 'mixCacheWrite' },
  { key: 'o', cost: 'co', label: 'mixOutput' }
]

// 样稿：参考截图的干净布局。左边大数字和来源，右边按日、周、月的曲线，下面总数、按类型的细条和明细表；点模型看详情。

export type CleanMetric = 'tokens' | 'cost'

interface Series {
  key: string
  tone: string
  values: number[]
}

const W = 600
const H = 200

function niceMax(value: number): number {
  if (!(value > 0)) return 1
  const exp = Math.pow(10, Math.floor(Math.log10(value)))
  for (const step of [1, 1.2, 1.6, 2, 2.4, 3, 4, 6, 8, 10]) if (value <= step * exp) return step * exp
  return 10 * exp
}

// Catmull-Rom 转贝塞尔，y 夹在 0 以上，平滑但不下穿底线。
function smoothPath(points: Array<[number, number]>): string {
  if (!points.length) return ''
  if (points.length === 1) return `M${points[0][0]} ${points[0][1]}`
  let d = `M${points[0][0]} ${points[0][1]}`
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[i + 2] ?? p2
    const c1y = Math.min(H, p1[1] + (p2[1] - p0[1]) / 6)
    const c2y = Math.min(H, p2[1] - (p3[1] - p1[1]) / 6)
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6} ${c1y} ${p2[0] - (p3[0] - p1[0]) / 6} ${c2y} ${p2[0]} ${p2[1]}`
  }
  return d
}

interface ChartProps {
  series: Series[]
  labels: string[]
  format: (n: number) => string
  picked?: number
  onPick?: (index: number) => void
  height?: number
  stacked?: boolean
}

export function CleanChart({ series: raw, labels, format, picked, onPick, height = 220, stacked = false }: ChartProps) {
  const count = labels.length
  // 叠起来画：每条线是它和下面几条的和，面积从上往下盖，线不再互相穿插。
  const series = stacked
    ? raw.map((s, k) => ({ ...s, values: s.values.map((_, i) => raw.slice(0, k + 1).reduce((sum, item) => sum + (item.values[i] ?? 0), 0)) }))
    : raw
  const drawn = stacked ? [...series].reverse() : series
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)))
  const x = (i: number): number => (count <= 1 ? W / 2 : (i / (count - 1)) * W)
  const y = (v: number): number => H - (v / max) * H
  const ticks = [1, 0.75, 0.5, 0.25, 0]
  const shown = labels.map((label, i) => (i === 0 || i === count - 1 || i === Math.round((count - 1) / 2) ? label : ''))
  return (
    <div className="clean-chart" style={{ '--chart-h': `${height}px` } as CSSProperties}>
      <div className="clean-chart-plot">
        {ticks.map((f) => (
          <span key={f} className="clean-chart-tick" style={{ '--f': f } as CSSProperties}><b>{f > 0 ? format(max * f) : '0'}</b></span>
        ))}
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" data-stacked={stacked || undefined}>
          {drawn.map((s) => {
            const pts = s.values.map((v, i) => [x(i), y(v)] as [number, number])
            const line = smoothPath(pts)
            return (
              <g key={s.key} style={{ '--tone': s.tone } as CSSProperties}>
                <path className="clean-chart-area" d={`${line} L${W} ${H} L0 ${H} Z`} />
                <path className="clean-chart-line" d={line} vectorEffect="non-scaling-stroke" />
              </g>
            )
          })}
          {picked !== undefined ? <line className="clean-chart-rule" x1={x(picked)} x2={x(picked)} y1="0" y2={H} vectorEffect="non-scaling-stroke" /> : null}
        </svg>
        {picked !== undefined ? (
          <span className="clean-chart-dots" aria-hidden="true">
            {series.map((s, k) => ((raw[k]?.values[picked] ?? 0) > 0 ? <i key={s.key} style={{ '--tone': s.tone, left: `${(x(picked) / W) * 100}%`, top: `${(y(s.values[picked]) / H) * 100}%` } as CSSProperties} /> : null))}
          </span>
        ) : null}
        {onPick ? (
          <div className="clean-chart-hits" style={{ '--count': count } as CSSProperties}>
            {labels.map((label, i) => (
              <button key={i} type="button" aria-label={label} aria-pressed={picked === i} onClick={() => onPick(i)} onPointerEnter={() => onPick(i)} />
            ))}
          </div>
        ) : null}
      </div>
      <div className="clean-chart-axis" aria-hidden="true">
        {shown.map((label, i) => (label ? <span key={i} style={{ left: `${(x(i) / W) * 100}%` }} data-edge={i === 0 ? 'start' : i === count - 1 ? 'end' : undefined}>{label}</span> : null))}
      </div>
    </div>
  )
}

interface TypeBarProps {
  title: string
  parts: TokenParts
  pick: 'tokens' | 'cost'
  own: ProfileText
  money: (usd: number, compact?: boolean) => string
  aside?: string
}

export function CleanTypeBar({ title, parts, pick, own, money, aside }: TypeBarProps) {
  const items = MIX_PARTS.map((part) => ({ key: part.key, label: own[part.label], value: pick === 'cost' ? parts[part.cost] : parts[part.key] }))
  const total = items.reduce((sum, item) => sum + item.value, 0)
  return (
    <div className="clean-type">
      <div className="clean-type-head"><h3>{title}</h3>{aside ? <span>{aside}</span> : null}</div>
      <div className="clean-type-bar" aria-hidden="true">
        {items.map((item) => (item.value > 0 ? <i key={item.key} data-part={item.key} style={{ flexGrow: item.value }} /> : null))}
        {total > 0 ? null : <i data-part="x" style={{ flexGrow: 1 }} />}
      </div>
      <ul className="clean-type-legend">
        {items.map((item) => (
          <li key={item.key} data-part={item.key}><i aria-hidden="true" /><span>{item.label}</span><b className="ui-num">{pick === 'cost' ? (item.value > 0 ? money(item.value) : '—') : compactNumber(item.value)}</b></li>
        ))}
      </ul>
    </div>
  )
}

interface OverviewProps {
  range: UsageRange
  days: readonly UsageDayDetail[] | undefined
  parts: TokenParts | undefined
  tokens: number
  cost: number
  sessions: number
  providers: Array<{ provider: string; tokens: number; cost: number }>
  providerName: (provider: string) => string
  providerTone: (provider: string) => string
  own: ProfileText
  money: (usd: number, compact?: boolean) => string
  metric: CleanMetric
  setMetric: (metric: CleanMetric) => void
  /** 大数字旁的货币小下拉，只在看费用时出现 */
  currencyPicker?: ReactNode
}

const TREND_TITLE: Record<CleanMetric, Record<PeriodGrain, keyof ProfileText>> = {
  tokens: { day: 'cleanTrendTokensDay', week: 'cleanTrendTokensWeek', month: 'cleanTrendTokensMonth' },
  cost: { day: 'cleanTrendCostDay', week: 'cleanTrendCostWeek', month: 'cleanTrendCostMonth' }
}

const GRAIN_LABEL: Record<PeriodGrain, 'grainDay' | 'grainWeek' | 'grainMonth'> = { day: 'grainDay', week: 'grainWeek', month: 'grainMonth' }

export function CleanOverview({ range, days, parts, tokens, cost, sessions, providers, providerName, providerTone, own, money, metric, setMetric, currencyPicker }: OverviewProps) {
  const [pickedGrain, setGrain] = useState<PeriodGrain>('day')
  const grains = RANGE_GRAINS[range]
  const grain = grains.includes(pickedGrain) ? pickedGrain : 'day'
  const periods = useMemo(() => overviewPeriods(days, grain, range), [days, grain, range])
  const [picked, setPicked] = useState<number | null>(null)
  useEffect(() => setPicked(null), [grain, range])
  const valueOf = (v: { tokens: number; cost: number }): number => (metric === 'cost' ? v.cost : v.tokens)
  const format = (n: number): string => (metric === 'cost' ? money(n, true) : tokenMillions(n))
  const series: Series[] = providers.map((item) => ({
    key: item.provider,
    tone: providerTone(item.provider),
    values: periods.map((p) => p.models.filter((m) => providerOf([m.source]) === item.provider).reduce((sum, m) => sum + valueOf(m), 0))
  }))
  const months = own.months.split(',')
  const weekdays = own.weekdaysFull.split(',')
  const md = (date: string): string => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
  const labels = periods.map((p) => (grain === 'month' ? months[Number(p.key.slice(5, 7)) - 1] : md(p.from)))
  const index = picked ?? periods.length - 1
  const current: UsagePeriod | undefined = periods[index]
  const partial = current ? isPartial(current, index === periods.length - 1) : false
  const change = current ? changeRatio(valueOf(current), previousValue(periods[index - 1], current, partial, (d) => valueOf(d))) : null
  const title = (p: UsagePeriod): string => {
    if (grain === 'month') return fill(own.periodMonth, { y: p.key.slice(0, 4), m: Number(p.key.slice(5, 7)) })
    const d = new Date(Number(p.from.slice(0, 4)), Number(p.from.slice(5, 7)) - 1, Number(p.from.slice(8, 10)))
    if (grain === 'day') return `${fill(own.periodDay, { m: d.getMonth() + 1, d: d.getDate() })} ${weekdays[(d.getDay() + 6) % 7]}`
    return `${md(p.from)} – ${md(p.to)}`
  }
  const compare = grain === 'day' ? own.vsDay : grain === 'week' ? (partial ? own.vsWeekSoFar : own.vsWeek) : partial ? own.vsMonthSoFar : own.vsMonth
  const totalShare = providers.reduce((sum, item) => sum + valueOf(item), 0) || 1
  const hit = parts ? cacheHitRate(parts) : null
  const savings = computeTokenSavings(parts, cost)
  const currentHit = current ? cacheHitRate(current.parts) : null

  return (
    <section className="clean-overview profile-rise" style={{ '--i': 1 } as CSSProperties} data-testid="profile-periods">
      <div className="clean-bar">
        {grains.length > 1 ? renderUsageToggle({ kind: 'range', value: grain, label: own.periodGrain, options: grains.map((value) => ({ value, label: own[GRAIN_LABEL[value]] })), onChange: (value) => setGrain(value as PeriodGrain) }) : null}
        {renderUsageToggle({ kind: 'range', value: metric, label: own.trendMetric, options: [{ value: 'tokens', label: 'Token' }, { value: 'cost', label: own.cost }], onChange: (value) => setMetric(value as CleanMetric) })}
      </div>
      <div className="clean-hero">
        <div className="clean-lead">
          <span className="clean-big-row">
            <b className="clean-big ui-num">{metric === 'cost' ? money(cost) : compactNumber(tokens)}</b>
            {metric === 'cost' ? currencyPicker : null}
          </span>
          <span className="clean-sub">{fill(own.cleanSessions, { n: sessions.toLocaleString() })}{metric === 'cost' ? ` · ${own.cleanEstimate}` : ''}</span>
          <ul className="clean-sources">
            {providers.map((item) => {
              const icon = providerFavicon(item.provider)
              return (
                <li key={item.provider} style={{ '--tone': providerTone(item.provider) } as CSSProperties}>
                  <span className="clean-source-name">
                    <i className="clean-dot" aria-hidden="true" />
                    {icon ? <img src={icon} alt="" aria-hidden="true" /> : null}
                    <span>{providerName(item.provider)}</span>
                  </span>
                  <b className="ui-num">{metric === 'cost' ? money(item.cost) : compactNumber(item.tokens)}</b>
                  <span className="clean-source-meta ui-meta-num">
                    {fill(metric === 'cost' ? own.cleanShareCost : own.cleanShareTokens, { share: shareText(valueOf(item) / totalShare) })}
                    {' · '}
                    {metric === 'cost' ? `${compactNumber(item.tokens)} Token` : money(item.cost)}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
        <div className="clean-trend">
          <div className="clean-trend-head">
            <h2>{own[TREND_TITLE[metric][grain]]}</h2>
          </div>
          {periods.length ? <CleanChart series={series} labels={labels} format={format} picked={index} onPick={setPicked} stacked /> : null}
          {current ? (
            <div className="clean-readout" data-testid="profile-period-detail">
              <span className="clean-readout-title">{title(current)}{partial ? <em>{grain === 'week' ? own.thisWeek : own.thisMonth}</em> : null}</span>
              <span><b className="ui-num">{compactNumber(current.tokens)}</b> Token</span>
              <span><b className="ui-num">{current.cost > 0 ? money(current.cost) : '—'}</b></span>
              <span>{own.mixHitRate} <b className="ui-num">{currentHit === null ? '—' : shareText(currentHit)}</b></span>
              {change !== null ? <span className="clean-change" data-dir={change >= 0 ? 'up' : 'down'}>{compare} {change >= 0 ? '+' : '−'}{shareText(Math.abs(change))}</span> : null}
            </div>
          ) : null}
        </div>
      </div>

      {parts ? (
        <>
          <div className="clean-block">
            <h2>{own.cleanTotals}</h2>
            <dl className="clean-totals">
              <div><dt>{own.cleanProcessed}</dt><dd className="ui-num">{compactNumber(parts.i + parts.cr + parts.cw + parts.o)}</dd></div>
              <div><dt>{own.mixCacheRead}</dt><dd className="ui-num">{compactNumber(parts.cr)}</dd></div>
              <div><dt>{own.mixInput}</dt><dd className="ui-num">{compactNumber(parts.i)}</dd></div>
              <div><dt>{own.mixOutput}</dt><dd className="ui-num">{compactNumber(parts.o)}</dd></div>
              <div><dt>{own.mixSaved}</dt><dd className="ui-num">{parts.sv > 0 ? money(parts.sv) : '—'}</dd></div>
            </dl>
          </div>
          <div className="clean-types">
            <CleanTypeBar title={own.cleanCostByType} parts={parts} pick="cost" own={own} money={money} />
            <CleanTypeBar title={own.cleanTokensByType} parts={parts} pick="tokens" own={own} money={money} aside={hit === null ? undefined : `${own.mixHitRate} ${shareText(hit)}`} />
          </div>
          {savings.hasSavings ? (
            <div className="clean-block" data-testid="profile-token-savings">
              <h2>{own.savingsTitle}</h2>
              <dl className="clean-totals">
                <div><dt>{own.savingsReused}</dt><dd className="ui-num">{compactNumber(savings.cacheReadTokens)}</dd></div>
                <div><dt>{own.mixHitRate}</dt><dd className="ui-num">{savings.hitRate === null ? '—' : shareText(savings.hitRate)}</dd></div>
                <div><dt>{own.mixSaved}</dt><dd className="ui-num">{savings.savedUsd > 0 ? money(savings.savedUsd) : '—'}</dd></div>
                <div><dt>{own.savingsListCost}</dt><dd className="ui-num">{savings.listCostUsd > 0 ? money(savings.listCostUsd) : '—'}</dd></div>
                <div><dt>{own.savingsRatio}</dt><dd className="ui-num">{savings.costSavingsRatio === null ? '—' : shareText(savings.costSavingsRatio)}</dd></div>
              </dl>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}

interface DialogProps {
  entry: UsageModelShare
  name: string
  providerName: string
  tone: string
  totalCost: number
  days: readonly UsageDayDetail[] | undefined
  own: ProfileText
  money: (usd: number, compact?: boolean) => string
  metric: CleanMetric
  onClose: () => void
}

export function CleanModelDialog({ entry, name, providerName, tone, totalCost, days, own, money, metric, onClose }: DialogProps) {
  useEffect(() => {
    // 先接住 Escape，免得页面自己的返回快捷键把整页也关掉。
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  const periods = useMemo(() => (days?.length ? usagePeriods(days, 'day', 30) : []), [days])
  const md = (date: string): string => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
  const values = periods.map((p) => {
    const m = p.models.find((item) => item.key === entry.key)
    return m ? (metric === 'cost' ? m.cost : m.tokens) : 0
  })
  const icon = providerFavicon(providerOf(entry.sources))
  const hit = cacheHitRate(entry.parts)
  // 挂到 body 上：页面容器有 container 查询，会把 fixed 定位困在页面里。
  return createPortal(
    <div className="clean-modal" role="presentation" onClick={onClose} data-testid="clean-model-detail">
      <div className="clean-modal-card" role="dialog" aria-modal="true" aria-label={name} onClick={(event) => event.stopPropagation()} style={{ '--tone': tone } as CSSProperties}>
        <CloseButton className="clean-modal-close" onPress={onClose} aria-label={own.cleanClose} />
        <div className="clean-modal-head">
          <h2>{icon ? <img src={icon} alt="" aria-hidden="true" /> : null}{name}</h2>
          <p>{providerName} · {fill(own.cleanShareCost, { share: shareText(totalCost > 0 ? entry.cost / totalCost : 0) })}</p>
        </div>
        <dl className="clean-modal-stats">
          <div><dt>{own.cost}</dt><dd className="ui-num">{entry.cost > 0 ? money(entry.cost) : '—'}</dd></div>
          <div><dt>Token</dt><dd className="ui-num">{compactNumber(entry.tokens)}</dd></div>
          <div><dt>{own.cleanPerMillion}</dt><dd className="ui-num">{entry.tokens > 0 && entry.cost > 0 ? money((entry.cost / entry.tokens) * 1e6) : '—'}</dd></div>
          <div><dt>{own.mixHitRate}</dt><dd className="ui-num">{hit === null ? '—' : shareText(hit)}</dd></div>
        </dl>
        {periods.length ? (
          <CleanChart series={[{ key: entry.key, tone, values }]} labels={periods.map((p) => md(p.from))} format={(n) => (metric === 'cost' ? money(n, true) : tokenMillions(n))} height={180} />
        ) : null}
        {entry.parts ? (
          <div className="clean-types">
            <CleanTypeBar title={own.cleanCostByType} parts={entry.parts} pick="cost" own={own} money={money} />
            <CleanTypeBar title={own.cleanTokensByType} parts={entry.parts} pick="tokens" own={own} money={money} />
          </div>
        ) : null}
      </div>
    </div>,
    document.body
  )
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { renderUsageToggle } from '../../patterns/UsagePattern'
import { Button, CloseButton, ColorWell, QrCode, Switch, TextField, showToast } from '../../ui'
import { Copy, Download } from '../../ui/icons'
import { compactNumber, shareText } from './usage-format'
import { fill, type ProfileText } from './profile-text'
import { earliestShareDay, shareWindow } from './share-window'
import { avatarHex, cardAccent } from './card-accent'
import type { UsageDayDetail } from '../../../../shared/usage-stats'

// 把用量做成一张能发出去的图。两种样式：超市小票、终端名片。图只在本机生成，复制到剪贴板或存成 PNG。

export type ShareLook = 'receipt' | 'card'

export interface ShareModel {
  key: string
  label: string
  tokens: number
  cost: number
}

export interface ShareData {
  name: string
  login: string | null
  avatarUrl?: string
  rangeLabel: string
  rangeKey: string
  tokens: number
  cost: number
  savings: number
  sessions: number
  activeDays: number
  hitRate: number | null
  models: ShareModel[]
}

interface ShareProps {
  data: ShareData
  placeholder?: ReactNode
  own: ProfileText
  money: (usd: number, compact?: boolean) => string
  range: string
  rangeOptions: Array<{ value: string; label: string }>
  rangeLabel: string
  onRange: (value: string) => void
  // 每日明细和模型名，用来算自选起始日期以来的用量。
  days: readonly UsageDayDetail[] | undefined
  modelLabel: (key: string, source: string) => string
  onConnectGithub: () => void
  onClose: () => void
}

// 小票上的码扫出来是砚的仓库。
const REPO_URL = 'https://github.com/Yu-DaTouX/Inkstone'
const CUSTOM = 'custom'

function daysBefore(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00`)
  d.setDate(d.getDate() - n)
  const two = (v: number): string => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

const RECEIPT_ROWS = 5

function stamp(): string {
  const d = new Date()
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

// 不附扫码时的条形码只是装饰：由数字算出粗细，同样的用量每次画出来一样。
function Barcode({ seed }: { seed: string }) {
  const bars = useMemo(() => {
    let h = 2166136261
    for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
    const out: Array<{ x: number; w: number }> = []
    let x = 0
    while (x < 236) {
      h = Math.imul(h ^ (h >>> 13), 1597334677)
      const w = 1 + ((h >>> 4) & 3)
      const gap = 1 + ((h >>> 9) & 1)
      out.push({ x, w: Math.min(w, 240 - x) })
      x += w + gap
    }
    return out
  }, [seed])
  return (
    <svg className="share-barcode" viewBox="0 0 240 40" preserveAspectRatio="none" aria-hidden="true">
      {bars.map((b, i) => <rect key={i} x={b.x} y="0" width={b.w} height="40" />)}
    </svg>
  )
}

function Line({ left, right, strong }: { left: ReactNode; right: ReactNode; strong?: boolean }) {
  return <div className="share-line" data-strong={strong || undefined}><span>{left}</span><b>{right}</b></div>
}

function Receipt({ data, own, money, withId, withCost, withRepo, when }: { data: ShareData; own: ProfileText; money: ShareProps['money']; withId: boolean; withCost: boolean; withRepo: boolean; when: string }) {
  const shown = data.models.slice(0, RECEIPT_ROWS)
  const rest = data.models.slice(RECEIPT_ROWS)
  const restTokens = rest.reduce((sum, m) => sum + m.tokens, 0)
  const restCost = rest.reduce((sum, m) => sum + m.cost, 0)
  const who = withId && data.login ? `@${data.login}` : data.name
  const items = rest.length ? [...shown, { key: '__rest', label: fill(own.shareOthers, { n: rest.length }), tokens: restTokens, cost: restCost }] : shown
  const serial = `${compactNumber(data.tokens)}-${data.sessions}-${data.activeDays}`.replace(/[^0-9A-Za-z-]/g, '')
  return (
    <div className="share-receipt">
      <header>
        <b className="share-receipt-shop">{own.shareShop}</b>
        <span>{own.shareReceiptTitle}</span>
      </header>
      <div className="share-rule" />
      <Line left={own.shareWho} right={who} />
      <Line left={own.shareRange} right={data.rangeLabel} />
      <Line left={own.shareTime} right={when} />
      <div className="share-rule" />
      <div className="share-items" data-cost={withCost || undefined}>
        <span className="share-items-head" data-col="name">{own.shareItem}</span>
        <span className="share-items-head" data-col="tokens">Token</span>
        {withCost ? <span className="share-items-head" data-col="cost">{own.shareAmount}</span> : null}
        {items.map((m) => (
          <div key={m.key} className="share-items-row">
            <span data-col="name" title={m.label}>{m.label}</span>
            <span data-col="tokens">{compactNumber(m.tokens)}</span>
            {withCost ? <span data-col="cost">{m.cost > 0 ? money(m.cost) : '—'}</span> : null}
          </div>
        ))}
      </div>
      <div className="share-rule" />
      <Line left={own.shareSessions} right={data.sessions.toLocaleString()} />
      <Line left={own.shareActiveDays} right={fill(own.streakDays, { n: data.activeDays })} />
      <Line left={own.mixHitRate} right={data.hitRate === null ? '—' : shareText(data.hitRate)} />
      <div className="share-rule" />
      <Line left={own.shareTotalTokens} right={compactNumber(data.tokens)} strong />
      {withCost ? (
        <>
          {data.savings > 0 ? <Line left={own.shareSubtotal} right={money(data.cost + data.savings)} /> : null}
          {data.savings > 0 ? <Line left={own.shareDiscount} right={`-${money(data.savings)}`} /> : null}
          <Line left={own.shareDue} right={money(data.cost)} strong />
        </>
      ) : null}
      <div className="share-rule share-rule-double" />
      {withRepo ? (
        <div className="share-receipt-code" data-testid="usage-share-repo-code">
          <QrCode className="share-receipt-qr" value={REPO_URL} size={84} marginSize={0} />
        </div>
      ) : <Barcode seed={serial} />}
      <p className="share-serial">No. {serial}</p>
      <p className="share-thanks">{own.shareThanks}</p>
    </div>
  )
}

// 名片：按真名片 90×54 的比例，做成一个终端窗口。头像、名字和 GitHub ID 在上，下面一条命令和它的输出，二维码放在右下角。
function Avatar({ data, login, className }: { data: ShareData; login: string | null; className: string }) {
  const [broken, setBroken] = useState(false)
  const src = login && data.avatarUrl && !broken ? data.avatarUrl : null
  return (
    <span className={className} aria-hidden="true">
      {src ? <img src={src} alt="" onError={() => setBroken(true)} /> : <b>{(login ?? data.name).slice(0, 1).toUpperCase()}</b>}
    </span>
  )
}

function NameCard({ data, own, money, withId, withCost, accent }: { data: ShareData; own: ProfileText; money: ShareProps['money']; withId: boolean; withCost: boolean; accent: string }) {
  const login = withId ? data.login : null
  const hit = data.hitRate === null ? '—' : shareText(data.hitRate)
  const top = data.models[0]?.label
  const rows: Array<[string, string]> = [['tokens', compactNumber(data.tokens)], ['sessions', data.sessions.toLocaleString()], ['active', fill(own.streakDays, { n: data.activeDays })], ['cache hit', hit]]
  if (withCost) rows.push(['cost', data.cost > 0 ? money(data.cost) : '—'])
  if (top) rows.push(['model', top])
  return (
    <div className="share-nc" style={{ '--prompt': accent } as CSSProperties}>
      <div className="share-nc-dots" aria-hidden="true"><i /><i /><i /><span>inkstone — zsh</span></div>
      <div className="share-nc-term">
        <div className="share-nc-who">
          <Avatar data={data} login={login} className="share-nc-avatar" />
          <div><p className="share-nc-name">{login ?? data.name}</p><p className="share-nc-id">{login ? `github.com/${login}` : own.shareNoId}</p></div>
        </div>
        <p><em>~ $</em> inkstone usage --{data.rangeKey}</p>
        <dl className="share-nc-rows">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </div>
      {login ? <QrCode className="share-nc-qr" value={`https://github.com/${login}`} size={40} marginSize={0} /> : null}
    </div>
  )
}

function base64Blob(data: string): Blob {
  const bin = atob(data)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: 'image/png' })
}

// 预览按预览区缩放：卡片原尺寸放不下时整体等比缩小，居中且不溢出；放得下就保持原尺寸。
// 高度也不超过窗口能给的空间，免得小票把弹窗撑出滚动条。
const FIT_CHROME = 136

interface Fit {
  width: number
  height: number
  scale: number
}

function useFit(stage: RefObject<HTMLDivElement | null>, art: RefObject<HTMLDivElement | null>): Fit | null {
  const [fit, setFit] = useState<Fit | null>(null)
  useLayoutEffect(() => {
    const box = stage.current
    const el = art.current
    if (!box || !el) return
    const measure = (): void => {
      const style = getComputedStyle(box)
      const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      const width = el.offsetWidth
      const height = el.offsetHeight
      if (!width || !height) return
      const roomX = box.clientWidth - padX
      const roomY = window.innerHeight - FIT_CHROME - padY
      const scale = Math.min(1, roomX / width, roomY / height)
      const next = { width: Math.floor(width * scale), height: Math.floor(height * scale), scale: Math.max(0.2, scale) }
      setFit((prev) => (prev && prev.width === next.width && prev.height === next.height && prev.scale === next.scale ? prev : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    observer.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [stage, art])
  return fit
}

export function ShareDialog({ data, placeholder, own, money, range, rangeOptions, rangeLabel, onRange, days, modelLabel, onConnectGithub, onClose }: ShareProps) {
  const [look, setLook] = useState<ShareLook>('receipt')
  const [withId, setWithId] = useState(Boolean(data.login))
  // 费用是估算，别人看了容易当成账单，默认不带
  const [withCost, setWithCost] = useState(false)
  const [withRepo, setWithRepo] = useState(true)
  const [accentMode, setAccentMode] = useState<'avatar' | 'custom'>('avatar')
  const [customHex, setCustomHex] = useState('#7C5CFF')
  const [avatarColor, setAvatarColor] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setAvatarColor(null)
    if (data.avatarUrl) void avatarHex(data.avatarUrl).then((hex) => { if (live) setAvatarColor(hex) })
    return () => { live = false }
  }, [data.avatarUrl])
  const followHex = withId && data.login ? avatarColor : null
  const accent = (accentMode === 'custom' ? cardAccent(customHex) : followHex ? cardAccent(followHex) : null) ?? 'var(--accent)'
  const [from, setFrom] = useState<string | null>(null)
  const today = days?.at(-1)?.date ?? null
  const earliest = days ? earliestShareDay(days) : null
  const pickRange = (value: string): void => {
    if (value !== CUSTOM) {
      setFrom(null)
      onRange(value)
      return
    }
    if (!today) return
    const start = daysBefore(today, 13)
    setFrom(earliest && earliest > start ? earliest : start)
  }
  const shown = useMemo<ShareData>(() => {
    if (!from || !days) return { ...data, rangeLabel }
    const w = shareWindow(days, from)
    return {
      ...data,
      rangeLabel: fill(own.shareSince, { date: from }),
      rangeKey: `since ${from}`,
      tokens: w.tokens,
      cost: w.cost,
      savings: w.savings,
      sessions: w.sessions,
      activeDays: w.activeDays,
      hitRate: w.hitRate,
      models: w.models.map((m) => ({ key: m.key, label: modelLabel(m.key, m.source), tokens: m.tokens, cost: m.cost }))
    }
  }, [data, rangeLabel, from, days, own, modelLabel])
  const [busy, setBusy] = useState(false)
  const art = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const fit = useFit(stage, art)
  const when = useMemo(stamp, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  // 用砚已有的截屏通道截下预览这一块，所见即所得，深浅色跟着主题。
  const capture = async (): Promise<string | null> => {
    const el = art.current
    if (!el || placeholder) return null
    const r = el.getBoundingClientRect()
    const res = await window.yan.canvas.capture({ x: r.left, y: r.top, width: r.width, height: r.height })
    if (!res.ok) {
      showToast(own.shareFailed, { tone: 'danger', description: res.error })
      return null
    }
    return res.data
  }
  const copy = async (): Promise<void> => {
    setBusy(true)
    try {
      const png = await capture()
      if (!png) return
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': base64Blob(png) })])
      showToast(own.shareCopied, { tone: 'success' })
    } catch {
      showToast(own.shareFailed, { tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }
  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      const png = await capture()
      if (!png) return
      const res = await window.yan.saveImage(`data:image/png;base64,${png}`, `inkstone-${look}.png`)
      if (res.ok && !res.canceled) showToast(own.shareSaved, { tone: 'success' })
      else if (!res.ok) showToast(own.shareFailed, { tone: 'danger', description: res.error })
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div className="clean-modal share-modal" role="presentation" onClick={onClose} data-testid="usage-share">
      <div className="clean-modal-card share-dialog" role="dialog" aria-modal="true" aria-label={own.share} onClick={(event) => event.stopPropagation()}>
        <CloseButton className="clean-modal-close" onPress={onClose} aria-label={own.cleanClose} />
        <div ref={stage} className="share-stage" data-look={look}>
          <div className="share-fit" style={fit ? { width: fit.width, height: fit.height } : undefined}>
          <div ref={art} className="share-art" data-testid="usage-share-art" style={fit && fit.scale < 1 ? { transform: `scale(${fit.scale})` } : undefined}>
            {placeholder || (look === 'receipt'
              ? <Receipt data={shown} own={own} money={money} withId={withId} withCost={withCost} withRepo={withRepo} when={when} />
              : <NameCard data={shown} own={own} money={money} withId={withId} withCost={withCost} accent={accent} />)}
          </div>
          </div>
        </div>
        <div className="share-side">
          <h2>{own.share}</h2>
          <p className="share-side-note">{own.shareNote}</p>
          <div className="share-field">
            <span>{own.shareLook}</span>
            {renderUsageToggle({ kind: 'range', value: look, label: own.shareLook, options: [{ value: 'receipt', label: own.shareReceipt }, { value: 'card', label: own.shareCard }], onChange: (value) => setLook(value as ShareLook), testId: 'usage-share-look' })}
          </div>
          <div className="share-field">
            <span>{own.shareRange}</span>
            {renderUsageToggle({ kind: 'range', value: from ? CUSTOM : range, label: own.shareRange, options: today ? [...rangeOptions, { value: CUSTOM, label: own.shareCustom }] : rangeOptions, onChange: pickRange, testId: 'usage-share-range' })}
            {from ? (
              <TextField
                size="sm"
                type="date"
                aria-label={own.shareFrom}
                value={from}
                onChange={(value) => { if (value && (!earliest || value >= earliest) && (!today || value <= today)) setFrom(value) }}
                inputProps={{ min: earliest ?? undefined, max: today ?? undefined }}
                data-testid="usage-share-from"
              />
            ) : null}
          </div>
          <div className="share-switch">
            <Switch isSelected={withId && Boolean(data.login)} isDisabled={!data.login} onChange={setWithId}>{own.shareWithId}</Switch>
            {data.login ? <small>@{data.login}</small> : (
              <small className="share-id-hint">
                {own.shareIdHint}
                <Button size="sm" variant="ghost" onPress={onConnectGithub} data-testid="usage-share-connect-github">{own.shareIdConnect}</Button>
              </small>
            )}
          </div>
          <div className="share-switch">
            <Switch isSelected={withCost} onChange={setWithCost}>{own.shareWithCost}</Switch>
            <small>{own.shareCostHint}</small>
          </div>
          {look === 'card' ? (
            <div className="share-field">
              <span>{own.shareAccent}</span>
              <div className="share-accent">
                {renderUsageToggle({ kind: 'range', value: accentMode, label: own.shareAccent, options: [{ value: 'avatar', label: own.shareAccentAvatar }, { value: 'custom', label: own.shareAccentCustom }], onChange: (value) => setAccentMode(value as 'avatar' | 'custom'), testId: 'usage-share-accent' })}
                {accentMode === 'custom' ? <ColorWell label={own.shareAccentPick} value={customHex} onChange={setCustomHex} onChangeEnd={setCustomHex} testId="usage-share-accent-color" /> : null}
              </div>
              {accentMode === 'avatar' ? <small className="share-hint">{own.shareAccentHint}</small> : null}
            </div>
          ) : null}
          {look === 'receipt' ? (
            <div className="share-switch">
              <Switch isSelected={withRepo} onChange={setWithRepo} data-testid="usage-share-repo">{own.shareWithRepo}</Switch>
              <small>{own.shareRepoHint}</small>
            </div>
          ) : null}
          <div className="share-actions">
            <Button variant="primary" icon={<Copy />} isDisabled={busy || !!placeholder} onPress={() => void copy()}>{own.shareCopy}</Button>
            <Button variant="secondary" icon={<Download />} isDisabled={busy || !!placeholder} onPress={() => void save()}>{own.shareSave}</Button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

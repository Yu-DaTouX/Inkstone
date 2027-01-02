import { joinList } from '../../../../shared/ui-lang'
import { hourCycleOption } from '../../lib/time-format'
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { ChevronDown, RefreshCw, Settings, Ticket } from '../../ui/icons'
import { currentLang, useT, type MessageKey, type TFunc } from '../../i18n'
import { AccountBadge } from '../../patterns/AccountBadge'
import { nativeProvider } from '../../../../shared/codex-provider'
import { useStore } from '../../state/store'
import { LIVE_QUOTA_MIN_GAP_MS, LIVE_QUOTA_POLL_MS, publishAccountQuotaReport } from '../../state/live-quota'
import { Badge, Button, Card, EmptyState, IconButton, Notice, Spinner } from '../../ui'
import { ConfirmDialog } from '../../ui-coss/form-dialogs'
import { money } from '../../../../shared/quota-mini'
import { quotaReadingStale } from '../../../../shared/quota-forecast'
import {
  accountCardTitle,
  accountPlanLabel,
  accountRecoverAt,
  orderAccountCardsByState,
  orderAccountCardsForProvider,
  type AccountQuotaCard,
  type AccountQuotaReport,
  type AccountQuotaSource,
  type ResetCreditGroup
} from '../../../../shared/account-quota'
import { providerFavicon } from '../../patterns/provider-favicon'
import { quotaCountdown, quotaReadAgo, quotaWindowName } from '../../patterns/QuotaWindowRow'
import { refreshAntigravityQuota, useAntigravityQuotaStore } from '../../state/antigravity-quota'
import { AntigravityQuotaPaneSection } from './AntigravityQuota'
import { QuotaEmail } from './QuotaEmail'
import { QuotaMeter } from './QuotaMeter'
import type { QuotaPaneProps } from './types'
import './workbench.css'

const sourceKey = (source: AccountQuotaSource): MessageKey => `acct.source.${source}` as MessageKey
const GROUP_KEYS = new Set(['openai-codex', 'anthropic', 'google'])

function claudeCreditLimitName(t: TFunc, id: string): string {
  if (id === 'five_hour') return t('quota.win.fiveHour')
  if (id === 'seven_day') return t('quota.win.thisWeek')
  if (id === 'seven_day_opus') return 'Opus'
  if (id === 'seven_day_sonnet') return 'Sonnet'
  if (id === 'seven_day_overage_included') return 'Fable'
  return t('quota.credit.limits')
}

function groupByProvider(cards: AccountQuotaCard[]): { provider: string; cards: AccountQuotaCard[] }[] {
  const groups: { provider: string; cards: AccountQuotaCard[] }[] = []
  for (const card of cards) {
    const group = groups.find((entry) => entry.provider === card.provider)
    if (group) group.cards.push(card)
    else groups.push({ provider: card.provider, cards: [card] })
  }
  return groups.map((group) => ({ ...group, cards: orderAccountCardsByState(group.cards) }))
}

function quotaIdentity(card: AccountQuotaCard) {
  const title = accountCardTitle(card)
  const email = card.email || (title.includes('@') ? title : undefined)
  const alias = card.label && !card.label.includes('@') && card.label.toLowerCase() !== email?.split('@')[0].toLowerCase() ? card.label : undefined
  const publicName = alias || (email && card.name.includes('@') ? card.provider : card.name)
  return { email, alias, publicName }
}

export function QuotaPane({ visible = true }: QuotaPaneProps): ReactElement {
  'use no memo' // 渲染期读当前时间与语言
  const t = useT()
  const model = useStore((s) => s.session?.model)
  const antigravityTier = useStore((s) => s.session?.antigravity?.tier?.name)
  const provider = nativeProvider(model?.provider ?? '')
  const authProviders = useStore((s) => s.authProviders)
  const [report, setReport] = useState<AccountQuotaReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const checkedAt = useRef(0)
  const alive = useRef(true)
  const loadId = useRef(0)
  const [, setTick] = useState(0)
  const antigravity = useAntigravityQuotaStore()
  const isAntigravity = provider === 'antigravity'

  const load = useCallback(async (force = false) => {
    const requestId = ++loadId.current
    setLoading(true)
    if (force) void refreshAntigravityQuota(true)
    try {
      const next = await window.yan.accountQuota()
      if (!alive.current || requestId !== loadId.current) return
      publishAccountQuotaReport(next)
      setReport(next)
      setError('')
      checkedAt.current = next.checkedAt
    } catch (cause) {
      if (alive.current && requestId === loadId.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (alive.current && requestId === loadId.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!visible) return undefined
    alive.current = true
    void load()
    const tick = setInterval(() => setTick((value) => value + 1), 30_000)
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, LIVE_QUOTA_POLL_MS)
    const onFocus = (): void => {
      if (document.visibilityState === 'visible' && Date.now() - checkedAt.current >= LIVE_QUOTA_MIN_GAP_MS) void load()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      alive.current = false
      loadId.current += 1
      clearInterval(tick)
      clearInterval(poll)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [load, authProviders, visible])

  const switchTo = async (card: AccountQuotaCard): Promise<void> => {
    setBusyKey(card.key)
    setNotice('')
    try {
      const result = card.provider === 'openai-codex'
        ? await window.yan.codexAccountSwitch(card.key)
        : await window.yan.oauthAccountSwitch(card.provider, card.key)
      if (!alive.current) return
      setNotice(result.ok ? t('acct.switched', { name: quotaIdentity(card).publicName }) : t('acct.failed', { msg: result.error ?? '' }))
      if (result.ok) await load()
    } catch (cause) {
      if (alive.current) setNotice(t('acct.failed', { msg: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      // 隐藏只暂停轮询，保留挂载的面板仍要结束操作锁。
      setBusyKey(null)
    }
  }

  const redeem = async (card: AccountQuotaCard, creditId: string): Promise<void> => {
    if (!creditId) return
    setBusyKey(card.key)
    setNotice('')
    try {
      const result = await window.yan.accountResetCredit(card.provider, card.key, creditId)
      if (!alive.current) return
      setNotice(result.ok && result.outcome ? t(`quota.credit.${result.outcome}` as MessageKey) : t('acct.failed', { msg: result.error ?? '' }))
      if (result.ok) await load()
    } catch (cause) {
      if (alive.current) setNotice(t('acct.failed', { msg: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setBusyKey(null)
    }
  }

  const cards = orderAccountCardsForProvider(report?.cards ?? [], provider)
  const groups = groupByProvider(cards)
  const showAntigravity = isAntigravity || (antigravity.snapshot?.groups.length ?? 0) > 0
  const latestCheckedAt = Math.max(report?.checkedAt ?? 0, showAntigravity ? (antigravity.snapshot?.checkedAt ?? 0) : 0)
  const lang = currentLang()
  const time = latestCheckedAt
    ? new Date(latestCheckedAt).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit', ...hourCycleOption('h23') })
    : ''
  const now = Date.now()
  const busyLoading = loading || (showAntigravity && antigravity.loading)
  const showInitialLoading = !report && !showAntigravity && loading && !error
  const antigravitySection = showAntigravity ? (
    <AntigravityQuotaPaneSection
      snapshot={antigravity.snapshot}
      loading={antigravity.loading}
      active={isAntigravity}
      model={model}
      tierName={antigravityTier}
      now={now}
      icon={providerFavicon('antigravity')}
    />
  ) : null

  return (
    <div className="wb-quota" data-testid="v3-wb-quota">
      <div className="wb-quota-head">
        <span className="wb-quota-checked">{time ? t('quota.checkedAt', { time }) : null}</span>
        <span className="wb-quota-actions">
          <IconButton
            size="sm"
            variant="ghost"
            aria-label={t('quota.refresh')}
            onPress={() => void load(true)}
            isDisabled={showInitialLoading}
            isPending={busyLoading && !showInitialLoading}
            data-testid="v3-wb-quota-refresh"
          >
            <RefreshCw size={14} />
          </IconButton>
          <IconButton
            size="sm"
            variant="ghost"
            aria-label={t('quota.settings')}
            onPress={() => useStore.getState().openSettings('models')}
            data-testid="v3-wb-quota-settings"
          >
            <Settings size={14} />
          </IconButton>
        </span>
      </div>
      {error ? (
        <Notice tone="fail" compact data-testid="v3-wb-quota-error">
          {report ? t('quota.stale', { msg: error }) : t('acct.failed', { msg: error })}
        </Notice>
      ) : null}
      {notice ? <Notice compact data-testid="v3-wb-quota-notice">{notice}</Notice> : null}
      {report?.credentialProblem ? (
        <Notice tone="fail" compact data-testid="v3-wb-quota-credentials">
          {t('quota.credentialsUnreadable')}
        </Notice>
      ) : null}

      {isAntigravity ? antigravitySection : null}
      {groups.map((group) => {
        const icon = providerFavicon(group.provider)
        const groupName = GROUP_KEYS.has(group.provider) ? t(`quota.group.${group.provider}` as MessageKey) : group.cards[0]?.name ?? group.provider
        const solo = group.cards.length === 1 && accountCardTitle(group.cards[0]) === groupName
        return (
          <section key={group.provider} className="wb-quota-group" aria-label={solo ? groupName : undefined} data-testid={`v3-wb-quota-group-${group.provider}`}>
            {solo ? null : (
              <header className="wb-quota-group-head">
                {icon ? <img className="wb-quota-group-icon" src={icon} alt="" aria-hidden="true" /> : null}
                <span className="wb-quota-group-name">{groupName}</span>
              </header>
            )}
            {group.cards.map((card) => (
              <QuotaCard
                key={`${card.source}:${card.key}`}
                card={card}
                visible={visible}
                icon={solo ? icon : null}
                busy={busyKey === card.key}
                locked={!!busyKey}
                onSwitch={() => void switchTo(card)}
                onRedeem={(creditId) => redeem(card, creditId)}
              />
            ))}
          </section>
        )
      })}
      {!isAntigravity ? antigravitySection : null}
      {showInitialLoading ? (
        <EmptyState size="sm" role="status" icon={<Spinner size="sm" />} title={t('quota.loading')} className="wb-note-block" data-testid="v3-wb-quota-loading" />
      ) : null}
      {report && cards.length === 0 && !showAntigravity ? (
        <EmptyState
          className="wb-note-block"
          data-testid="v3-wb-quota-empty"
          title={t('acct.emptyTitle')}
          action={
            <Button size="sm" variant="secondary" onPress={() => useStore.getState().openSettings('models')} data-testid="v3-wb-quota-empty-settings">
              {t('quota.emptyAction')}
            </Button>
          }
        />
      ) : null}
    </div>
  )
}

export function QuotaCard({
  card,
  busy,
  locked,
  onSwitch,
  onRedeem,
  icon = null,
  visible = true
}: {
  card: AccountQuotaCard
  visible?: boolean
  icon?: string | null
  busy: boolean
  locked: boolean
  onSwitch: () => void
  onRedeem: (creditId: string) => Promise<void>
}): ReactElement {
  'use no memo' // 渲染期读当前时间
  const t = useT()
  const [confirming, setConfirming] = useState<ResetCreditGroup | null>(null)
  const [unfolded, setUnfolded] = useState(false)
  const now = Date.now()
  const stale = quotaReadingStale(card.checkedAt, now, !!card.staleError)
  const { email, alias, publicName } = quotaIdentity(card)
  const plan = accountPlanLabel(card.plan)
  const tip = [
    card.source !== 'yan' ? t(sourceKey(card.source)) : '',
    card.alsoIn?.length ? t('acct.alsoIn', { list: joinList(card.alsoIn.map((source) => t(sourceKey(source)))) }) : ''
  ]
    .filter(Boolean)
    .join(' · ')
  const limited = card.status === 'limited'
  const recoverAt = limited ? accountRecoverAt(card, now) : undefined
  const foldable = limited && card.windows.length > 0
  const folded = foldable && !unfolded
  const status = card.status === 'expired'
    ? <Badge tone="ask">{t('quota.expiredBadge')}</Badge>
    : limited
      ? recoverAt === undefined ? <Badge tone="fail">{t('quota.limitReached')}</Badge> : null
      : card.active
        ? <Badge tone="ok" data-testid="v3-wb-quota-active">{t('acct.active')}</Badge>
        : stale && !card.staleError && (card.windows.length || card.balance)
          ? (
            <span title={t('quota.staleTip')} data-testid="v3-wb-quota-stale">
              <Badge>{quotaReadAgo(t, card.checkedAt, now, false)}</Badge>
            </span>
          )
          : null
  const sessionNames = useStore((s) => card.sessionIds?.map(id =>
    s.manualTitles?.[id] || s.titles?.[id] || s.sessions?.find(item => item.id === id)?.title || id.slice(0, 8)
  ).join(' · '))
  const nameLine = (
    <span className="wb-quota-name" title={tip || undefined}>
      {card.instance && <AccountBadge instance={card.instance} />}
      {email ? (
        <QuotaEmail key={visible ? email : ''} email={email} alias={alias} />
      ) : (
        <span className="wb-quota-name-main">{publicName}</span>
      )}
      {sessionNames ? <span className="wb-quota-name-plan truncate" title={sessionNames}>{sessionNames}</span> : null}
      {plan ? <span className="wb-quota-name-plan" data-testid="v3-wb-quota-plan">{plan}</span> : null}
    </span>
  )
  const recover = recoverAt !== undefined ? (
    <span className="wb-quota-recover ui-meta-num" data-testid="v3-wb-quota-recover">{t('quota.recoverIn', { t: quotaCountdown(t, recoverAt - now) })}</span>
  ) : null
  const credits = card.resetCredits
  const shortNames = card.windows.map((window) => quotaWindowName(t, window))
  const names = shortNames.map((name, index) => (shortNames.indexOf(name) === shortNames.lastIndexOf(name) ? name : card.windows[index].label))
  const creditGroups = credits?.groups ?? (credits ? [credits] : [])
  const creditName = (group: ResetCreditGroup): string => t(`quota.credit.kind.${group.kind ?? 'default'}` as MessageKey)
  const confirmedGroup = creditGroups.find((group) => group.nextId && group.nextId === confirming?.nextId)
  const confirmLimits = joinList([...new Set(confirming?.clears?.map((id) => claudeCreditLimitName(t, id)))]) || t('quota.credit.limits')

  return (
    <Card as="section" padding="none" className="wb-quota-card" data-active={card.active ? '1' : undefined} data-limited={limited ? '1' : undefined} data-folded={folded ? '1' : undefined} data-testid={`v3-wb-quota-card-${card.source}-${card.provider}`}>
      <div className="wb-quota-id">
        {icon ? <img className="wb-quota-group-icon" src={icon} alt="" aria-hidden="true" /> : null}
        {!foldable || email ? nameLine : null}
        {foldable ? (
          <button type="button" className="wb-quota-fold" aria-label={email ? t('quota.details') : undefined} aria-expanded={!folded} onClick={() => setUnfolded((value) => !value)} data-testid="v3-wb-quota-fold">
            {!email ? nameLine : null}
            {recover}
            <ChevronDown className="wb-quota-fold-icon" size={14} aria-hidden="true" />
          </button>
        ) : recover}
        {status}
        {card.switchable && !card.active ? (
          <span className="wb-quota-switch-slot">
            <Button className="wb-quota-switch" size="sm" variant="secondary" isDisabled={locked} icon={busy && !confirming ? <Spinner size="xs" /> : undefined} onPress={onSwitch} data-testid="v3-wb-quota-switch">
              {t('acct.switch')}
            </Button>
          </span>
        ) : null}
      </div>

      {card.hint && card.status === 'ok' ? (
        <div className="wb-quota-hint">
          <Notice variant="hint" compact data-testid="v3-wb-quota-hint" action={card.provider === 'opencode' ? (
            <Button size="sm" variant="secondary" onPress={() => void window.yan.browser.openExternal('https://opencode.ai/console')} data-testid="v3-wb-quota-console">
              {t('quota.openConsole')}
            </Button>
          ) : undefined}>{card.hint}</Notice>
        </div>
      ) : null}
      {card.status === 'error' ? <p className="wb-quota-error" data-testid="v3-wb-quota-card-error">{card.error}</p> : null}
      {card.status === 'expired' ? (
        <div className="wb-quota-error wb-quota-expired" data-tone="ask">
          <span data-testid="v3-wb-quota-expired-hint">{card.hint || t('quota.expiredTip')}</span>
          <Button size="sm" variant="secondary" onPress={() => useStore.getState().openSettings('models')} data-testid="v3-wb-quota-login">
            {t('quota.login')}
          </Button>
        </div>
      ) : null}
      {card.staleError && card.status !== 'error' ? <p className="wb-quota-error" data-tone="ask" data-testid="v3-wb-quota-stale-error">{[t('quota.readFailed', { msg: card.staleError }), quotaReadAgo(t, card.checkedAt, now, true)].join(' · ')}</p> : null}

      {card.balance && !folded ? (
        <div className="wb-quota-balance" data-tone={stale ? 'stale' : 'ok'}>
          <span className="wb-quota-win-label">{card.balance.label}</span>
          {card.balance.amount === null ? (
            <span className="wb-quota-balance-value" data-missing="1">{t('quota.balanceMissing')}</span>
          ) : (
            <span className="wb-quota-balance-value ui-meta-num">{money(card.balance.amount, card.balance.currency)}</span>
          )}
        </div>
      ) : null}
      {card.windows.length && !folded ? (
        <div className="wb-quota-wins">
          {card.windows.map((window, index) => (
            <QuotaMeter key={window.id} window={window} name={names[index]} stale={stale} now={now} t={t} />
          ))}
        </div>
      ) : null}

      {creditGroups.filter((group) => group.count > 0).map((group) => {
        const name = creditName(group)
        const expired = group.nextExpiresAt !== undefined && group.nextExpiresAt <= now
        const available = !!group.nextId && !expired && !stale
        const expiry = group.nextExpiresAt !== undefined ? t('quota.credit.expireIn', { t: quotaCountdown(t, group.nextExpiresAt - now) }) : ''
        return (
          <div key={group.kind ?? 'default'} className="wb-quota-credits" data-testid="v3-wb-quota-credits" data-credit-kind={group.kind ?? 'default'} title={[name, expiry, available ? '' : t('quota.credit.unavailable')].filter(Boolean).join(' · ')}>
            <Ticket size={13} aria-hidden="true" />
            <span className="wb-quota-credits-count">{name} <span className="ui-num">×{group.count}</span></span>
            <span className="wb-quota-credits-exp ui-meta-num">{expiry}</span>
            <Button className="wb-quota-credits-use" size="sm" variant="secondary" isDisabled={locked || !available} icon={busy && confirming?.kind === group.kind ? <Spinner size="xs" /> : undefined} onPress={() => setConfirming({ ...group })} data-testid="v3-wb-quota-credit-use" aria-label={t('quota.credit.useKind', { kind: name })}>
              {available ? t('quota.credit.use') : t('quota.credit.unavailable')}
            </Button>
          </div>
        )
      })}
      <ConfirmDialog
        isOpen={confirming !== null}
        onOpenChange={(open) => { if (!open) setConfirming(null) }}
        title={t('quota.credit.confirmTitle', { kind: confirming ? creditName(confirming) : '' })}
        description={t(confirming?.kind === 'fable' ? 'quota.credit.confirmFableDesc' : 'quota.credit.confirmDesc', { name: publicName, limits: confirmLimits })}
        confirmLabel={t('quota.credit.confirmUse')}
        tone="danger"
        isConfirmDisabled={locked || stale || !confirmedGroup || (confirmedGroup.nextExpiresAt !== undefined && confirmedGroup.nextExpiresAt <= now)}
        onConfirm={() => { if (confirmedGroup?.nextId && confirming?.nextId === confirmedGroup.nextId) return onRedeem(confirming.nextId) }}
        confirmTestId="v3-wb-quota-credit-confirm"
      />
    </Card>
  )
}

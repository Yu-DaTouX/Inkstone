import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useI18n, useT } from '../../../i18n'
import {
  DEFAULT_REMOTE_ACCESS_SETTINGS,
  type RemoteAccessSettings,
  type RemoteAccessStatus,
  type RemoteDeviceRecord,
  type RemoteFirewallResult,
  type RemoteRelayClient,
  type RemoteSshStatus
} from '../../../../../shared/remote-protocol'
import { pairInviteAddress, pairInviteLink } from '../../../../../shared/pair-invite'
import { useStore } from '../../../state/store'
import { QrCode } from '../../../ui'
import { PrivateBlock, PrivateText } from '../../../ui-coss/private-mask'
import { generalText, type GeneralText } from './general-text'
import { devicesDataText } from './devices-data-text'
import { formatWhen, joinDescription } from './general-model'
import { Badge, Button, SettingsAlert, SettingsCard, SettingsEmpty, SettingsFold, SettingsInlineAlert, SettingsLine, SettingsSelect, SettingsSubLine, SettingsSwitch, SettingsText, SettingsValue } from '../coss/kit'
import { Bell, Eye } from '../../../ui/icons'
import { requestSettingReveal } from '../search/search-model'
import { settingsText } from '../settings-text'
import { PairingPanel, RelayPairingPanel, RelayRows, relaySettingsOf } from './RelaySettings'
import { ConfirmProvider, useConfirm } from '../capabilities/confirm'
import { remoteFirewallCommand } from '../../../../../shared/remote-control'
import { DeviceSsh, sshPlatformOf } from './DeviceSsh'
import { ControlComputers } from './ControlComputers'

type BindMode = 'tailscale' | 'radmin' | 'lan' | 'loopback'

const PHONE_NEEDS = { tailscale: 'devicesPhoneTailscale', radmin: 'devicesPhoneRadmin', lan: 'devicesPhoneLan' } as const satisfies Record<Exclude<BindMode, 'loopback'>, keyof GeneralText>

function bindModeOf(bind: string): BindMode {
  return bind === 'tailscale' || bind === 'radmin' || bind === 'loopback' ? bind : 'lan'
}

function secondsUntil(expiresAt: number | undefined, now: number): number {
  return typeof expiresAt === 'number' ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : 0
}

interface PairedEntry {
  key: string
  name: string
  via: 'direct' | 'relay' | null
  online: boolean
  pairedAt: number
  lastSeenAt: number | null
  revokedAt: number | null
  revoke: () => void
  forget: () => void
  device?: RemoteDeviceRecord
}

export interface DeviceListProps {
  devices: readonly RemoteDeviceRecord[]
  relayClients?: readonly RemoteRelayClient[]
  busy: boolean
  text: GeneralText
  lang: string
  onRevoke: (id: string) => void
  onForget: (id: string) => void
  onRelayRevoke?: (id: string) => void
  onRelayForget?: (id: string) => void
  /** 被控端监听的地址，用来给 SSH 授权行和防火墙规则限定网段 */
  sshHost?: string
  sshPrefix?: number
  ssh?: RemoteSshStatus
  onDesktop?: (id: string, on: boolean) => void
  onSsh?: (id: string, on: boolean) => void
  onSshRetry?: (id: string) => void
}

export function DeviceList({
  devices,
  relayClients = [],
  busy,
  text,
  lang,
  onRevoke,
  onForget,
  onRelayRevoke,
  onRelayForget,
  sshHost = '',
  sshPrefix,
  ssh,
  onSsh,
  onDesktop,
  onSshRetry
}: DeviceListProps): ReactElement {
  const sshPlatform = sshPlatformOf(typeof navigator === 'undefined' ? '' : navigator.userAgent)
  const local = devicesDataText(lang === 'en-US' ? 'en-US' : 'zh-CN')
  const tunnelOf = new Map(relayClients.map((client) => [client.id, client]))
  const linked = new Set(devices.map((device) => device.tunnelClientId).filter((id): id is string => !!id && tunnelOf.has(id)))
  const entries: PairedEntry[] = [
    ...devices.map((device) => {
      const tunnel = device.tunnelClientId ? tunnelOf.get(device.tunnelClientId) : undefined
      return {
        key: `direct:${device.id}`,
        name: device.name,
        via: tunnel ? tunnel.via ?? null : ('direct' as const),
        online: !!tunnel?.online,
        pairedAt: device.createdAt,
        lastSeenAt: Math.max(device.lastSeenAt ?? 0, tunnel?.lastSeenAt ?? 0) || null,
        revokedAt: device.revokedAt,
        revoke: () => {
          onRevoke(device.id)
          if (tunnel && tunnel.revokedAt === null) onRelayRevoke?.(tunnel.id)
        },
        forget: () => {
          onForget(device.id)
          if (tunnel) onRelayForget?.(tunnel.id)
        },
        device
      }
    }),
    ...relayClients.filter((client) => !linked.has(client.id)).map((client) => ({
      key: `relay:${client.id}`,
      name: client.name,
      via: client.via ?? null,
      online: client.online,
      pairedAt: client.addedAt,
      lastSeenAt: client.lastSeenAt,
      revokedAt: client.revokedAt,
      revoke: () => onRelayRevoke?.(client.id),
      forget: () => onRelayForget?.(client.id)
    }))
  ]
  if (entries.length === 0) {
    return (
      <div className="px-4 py-3">
        <SettingsEmpty testId="v3-devices-empty">{text.devicesNone}</SettingsEmpty>
      </div>
    )
  }
  const active = entries.filter((entry) => entry.revokedAt === null)
  const revoked = entries.filter((entry) => entry.revokedAt !== null)
  const row = (entry: PairedEntry, state: 'active' | 'revoked'): ReactElement => (
    <li
      className="flex flex-col gap-2 px-4 py-3"
      key={entry.key}
      data-testid={state === 'active' ? 'v3-device' : undefined}
      data-state={state === 'revoked' ? 'revoked' : undefined}
      data-via={entry.via ?? undefined}
    >
      <div className="flex items-center gap-4">
        <div className={state === 'revoked' ? 'flex min-w-0 flex-1 flex-col gap-0.5 opacity-64' : 'flex min-w-0 flex-1 flex-col gap-0.5'}>
          <span className="flex flex-wrap items-center gap-1.5 font-medium text-foreground text-sm">
            {entry.name}
            {entry.via ? <Badge variant="outline">{entry.via === 'relay' ? local.viaRelay : local.viaDirect}</Badge> : null}
            {state === 'active' && entry.online ? <Badge variant="success">{local.online}</Badge> : null}
          </span>
          <span className="text-muted-foreground text-xs">
            {state === 'active'
              ? `${text.devicesPairedAt.replace('{time}', formatWhen(entry.pairedAt, text.devicesNever, lang))} · ${text.devicesLastSeen.replace('{time}', formatWhen(entry.lastSeenAt, text.devicesNever, lang))}`
              : text.devicesRevokedAt.replace('{time}', formatWhen(entry.revokedAt, text.devicesNever, lang))}
          </span>
        </div>
        <Button variant="destructive-outline" size="sm" disabled={busy} onClick={state === 'active' ? entry.revoke : entry.forget}>
          {state === 'active' ? text.devicesRevoke : text.devicesForget}
        </Button>
      </div>
      {entry.device && onSsh ? (
        <DeviceSsh
          device={entry.device}
          host={sshHost}
          prefix={sshPrefix}
          platform={sshPlatform}
          busy={busy}
          ssh={ssh}
          onToggle={(on) => onSsh(entry.device!.id, on)}
          onDesktop={onDesktop ? (on) => onDesktop(entry.device!.id, on) : undefined}
          onRetry={onSshRetry ? () => onSshRetry(entry.device!.id) : undefined}
        />
      ) : null}
    </li>
  )
  return (
    <ul className="m-0 flex list-none flex-col divide-y divide-border p-0" data-testid="v3-device-list">
      {active.map((entry) => row(entry, 'active'))}
      {revoked.map((entry) => row(entry, 'revoked'))}
    </ul>
  )
}

function firewallFailure(t: ReturnType<typeof useT>, result: Extract<RemoteFirewallResult, { ok: false }>): string {
  if (result.reason === 'declined') return t('devices.firewallDeclined')
  if (result.reason === 'not-elevated') return t('devices.firewallNotElevated')
  return t('devices.firewallFailed', { error: result.error ?? result.reason })
}

function pairingLinkOf(status: RemoteAccessStatus | null): string | null {
  if (!status?.pairing) return null
  const target = pairInviteAddress(status)
  return target.ok ? pairInviteLink({ address: target.address, code: status.pairing.code }) : null
}

export function DevicesSettings(): ReactElement {
  return (
    <ConfirmProvider>
      <DevicesSettingsInner />
    </ConfirmProvider>
  )
}

function DevicesSettingsInner(): ReactElement {
  const { lang } = useI18n()
  const t = useT()
  const confirm = useConfirm()
  const text = generalText(lang)
  const labels = settingsText(lang)
  const local = devicesDataText(lang)
  const saved = useStore((s) => s.settings?.remoteAccess) ?? DEFAULT_REMOTE_ACCESS_SETTINGS
  const [status, setStatus] = useState<RemoteAccessStatus | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)
  const [firewallCopied, setFirewallCopied] = useState(false)
  const [firewall, setFirewall] = useState<'idle' | 'running' | RemoteFirewallResult>('idle')
  const [firewallCommandShown, setFirewallCommandShown] = useState(false)
  const [directUrl, setDirectUrl] = useState(saved.directUrl ?? '')
  const [now, setNow] = useState(() => Date.now())
  const alive = useRef(true)

  useEffect(() => setDirectUrl(saved.directUrl ?? ''), [saved.directUrl])
  useEffect(() => setFirewall('idle'), [status?.host, status?.port])

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const remote = await window.yan.remote.status()
      if (!alive.current) return
      setStatus(remote)
      setPollError('')
    } catch (cause) {
      if (alive.current) setPollError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    alive.current = true
    void refresh().finally(() => {
      if (alive.current) setBusy(false)
    })
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, 5000)
    return () => {
      alive.current = false
      window.clearInterval(id)
    }
  }, [refresh])

  // SSH 一键配置进行中：每秒刷新一次进度
  const sshRunning = !!status?.ssh?.jobs.some((job) => job.phase === 'running')
  useEffect(() => {
    if (!sshRunning) return undefined
    const id = window.setInterval(() => void refresh(), 1000)
    return () => window.clearInterval(id)
  }, [sshRunning, refresh])

  const relayPairing = status?.relay?.pairing ?? null
  const ticking = Boolean(status?.pairing || relayPairing)
  useEffect(() => {
    if (!ticking) return undefined
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [ticking, status?.pairing, relayPairing])

  const configure = (patch: Partial<RemoteAccessSettings>): void => {
    const next: RemoteAccessSettings = { ...saved, ...patch }
    setBusy(true)
    setError('')
    void window.yan.remote
      .configure(next)
      .then((value) => {
        const store = useStore.getState()
        if (store.settings) store.setSettings({ ...store.settings, remoteAccess: next })
        if (alive.current) setStatus(value)
      })
      .catch((cause) => {
        if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (alive.current) setBusy(false)
      })
  }

  const run = (action: () => Promise<RemoteAccessStatus | null>): void => {
    setBusy(true)
    setError('')
    void action()
      .then((value) => {
        if (alive.current) setStatus(value)
      })
      .catch((cause) => {
        if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (alive.current) setBusy(false)
      })
  }

  const lanAddresses = (status?.addresses ?? []).filter((entry) => entry.kind === 'lan').map((entry) => entry.address)
  const bindMode = bindModeOf(saved.bind)
  // 只在 Windows 上、被控端已经监听在非本机地址时给出防火墙命令
  const firewallCommand = /Windows/i.test(navigator.userAgent) && status?.running && status.host
    ? remoteFirewallCommand({ host: status.host, port: status.port })
    : null
  const lanChoices = bindMode === 'lan' && !lanAddresses.includes(saved.bind) ? [saved.bind, ...lanAddresses] : lanAddresses
  const radminMissing = bindMode === 'radmin' && !!status && !status.addresses.some((entry) => entry.kind === 'radmin')
  const chooseBind = (mode: BindMode): void => {
    if (mode === bindMode) return
    if (mode !== 'lan') {
      configure({ bind: mode })
      return
    }
    const first = lanAddresses[0]
    if (!first) {
      setError(text.devicesBindLanNone)
      return
    }
    configure({ bind: first })
  }
  const relay = relaySettingsOf(saved)
  const relayConnected = Boolean(status?.relay?.connected)
  const startError = saved.enabled && status && !status.running && status.error ? status.error : ''
  const loopbackOnly = !!status?.running && !pairInviteAddress(status).ok
  const link = pairingLinkOf(status)
  const directSeconds = secondsUntil(status?.pairing?.expiresAt, now)
  const relaySeconds = secondsUntil(relayPairing?.expiresAt, now)
  const activeRelayPairing = relayPairing && relaySeconds > 0 ? relayPairing : null
  const directPairing = status?.pairing && directSeconds > 0 && !activeRelayPairing ? status.pairing : null
  const directReady = !!status?.running && !loopbackOnly
  const canPair = directReady || (relay.enabled && relayConnected)

  const pairing = Boolean(directPairing || activeRelayPairing)
  // 浏览器只在 HTTPS 下给后台推送；配对链接是手机打开的网页地址，经中继或配了内网 HTTPS 入口时才是 https
  const httpsEntry = /^https:\/\//i.test(activeRelayPairing?.link ?? link ?? '')
  const phoneNeeds = !(relay.enabled && relayConnected) && bindMode !== 'loopback' ? text[PHONE_NEEDS[bindMode]] : ''
  const pairHints = [
    !status?.running && !saved.enabled ? text.devicesPairNeedsRunning : '',
    loopbackOnly && !(relay.enabled && relayConnected) ? text.devicesPairLoopback : '',
    relay.enabled && !relayConnected && !directReady ? local.pairRelayWaiting : ''
  ].filter(Boolean)

  const resetIdentity = async (): Promise<void> => {
    setNotice('')
    const first = await confirm({
      title: t('devices.resetIdentity'),
      body: t('devices.resetIdentityBody'),
      detail: t('devices.resetIdentityDetail'),
      confirmLabel: t('devices.resetIdentityAction'),
      tone: 'danger'
    })
    if (!first) return
    const again = await confirm({
      title: t('devices.resetIdentityAgain'),
      body: t('devices.resetIdentityAgainBody'),
      confirmLabel: t('devices.resetIdentityAgainAction'),
      tone: 'danger'
    })
    if (!again) return
    setBusy(true)
    try {
      const result = await window.yan.remote.resetIdentity()
      if (!result?.ok) {
        setError(t('devices.resetIdentityFailed', { error: result?.error ?? '' }))
        return
      }
      setError('')
      setNotice(
        t('devices.resetIdentityDone', {
          count: String(result.revokedDevices ?? 0),
          fingerprint: result.hostFingerprint ?? ''
        })
      )
      await refresh()
    } catch (cause) {
      setError(t('devices.resetIdentityFailed', { error: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const pairingBody = pairing ? (
    <>
      {directPairing ? (
        <PairingPanel
          testId="v3-devices-pairing"
          qr={link ? (
            <PrivateBlock key={link} size={144} testId="v3-devices-pairing-qr" showLabel={t('devices.showPairQr')} hideLabel={t('devices.hidePairQr')}>
              <QrCode value={link} title={text.devicesPairQr} />
            </PrivateBlock>
          ) : null}
        >
          <span className="text-foreground text-sm" data-testid="v3-devices-pairing-code">
            {text.devicesPairCode}: <strong className="tabular-nums"><PrivateText key={directPairing.code} value={directPairing.code} showLabel={t('devices.showPairCode')} hideLabel={t('devices.hidePairCode')} /></strong>
          </span>
          <span className="text-muted-foreground text-xs">{text.devicesPairExpires.replace('{seconds}', String(directSeconds))}</span>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {link ? (
              <Button
                variant="outline"
                size="sm"
                data-testid="v3-devices-pairing-copy"
                onClick={() => {
                  void navigator.clipboard.writeText(link).then(
                    () => setCopied(true),
                    () => setCopied(false)
                  )
                }}
              >
                {copied ? text.devicesPairCopied : text.devicesPairCopy}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" disabled={busy} onClick={() => run(() => window.yan.remote.cancelPairing())}>
              {text.devicesPairCancel}
            </Button>
          </div>
        </PairingPanel>
      ) : null}
      {activeRelayPairing ? (
        <RelayPairingPanel
          pairing={activeRelayPairing}
          secondsLeft={relaySeconds}
          busy={busy}
          onCancel={() => run(() => window.yan.remote.relayCancel())}
        />
      ) : null}
      <div className="flex flex-col gap-1.5" data-testid="v3-devices-pair-paths" data-push={httpsEntry ? 'ready' : 'needs-https'}>
        <span className="flex items-start gap-2 text-muted-foreground text-xs">
          <Eye className="mt-px size-3.5 shrink-0" aria-hidden />
          {local.pathWatch}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
          <Bell className="size-3.5 shrink-0" aria-hidden />
          {httpsEntry ? local.pathPushReady : local.pathPushNeedsHttps}
          {httpsEntry ? null : (
            <Button variant="ghost" size="2xs" data-testid="v3-devices-pair-set-https" onClick={() => requestSettingReveal({ section: 'devices', id: 'devices-direct-url' })}>
              {local.pathSetHttps}
            </Button>
          )}
        </span>
      </div>
      {status?.hostFingerprint ? (
        <div className="flex flex-col gap-0.5" data-testid="v3-devices-host-fingerprint">
          <span className="text-foreground text-sm">
            {t('devices.hostFingerprint')}: <strong className="font-mono tabular-nums">{status.hostFingerprint}</strong>
          </span>
          <span className="text-muted-foreground text-xs">{t('devices.hostFingerprintHint')}</span>
        </div>
      ) : null}
    </>
  ) : null

  return (
    <section className="flex min-w-0 flex-col gap-6" data-testid="v3-devices-settings">
      {error || pollError ? <SettingsAlert tone="error">{error || pollError}</SettingsAlert> : null}
      {notice ? <SettingsAlert tone="success" testId="v3-devices-identity-reset-done">{notice}</SettingsAlert> : null}

      <SettingsCard title={labels.groupDevicesAccess}>
        <SettingsLine
          settingId="devices-enable"
          label={text.devicesEnable}
          description={(
            <>
              {text.devicesEnableDesc}
              {startError ? (
                <SettingsInlineAlert testId="v3-devices-start-error">{text.devicesStartFailed.replace('{error}', startError)}</SettingsInlineAlert>
              ) : null}
            </>
          )}
          control={
            <>
              {status?.running ? (
                <Badge variant={loopbackOnly ? 'warning' : 'success'} className="min-w-0 truncate" title={`${loopbackOnly ? text.devicesLocalOnly : text.devicesRunning} · ${status.host}:${status.port}`} data-testid="v3-devices-running" data-local-only={loopbackOnly || undefined}>
                  {loopbackOnly ? text.devicesBindLoopback : `${status.host}:${status.port}`}
                </Badge>
              ) : null}
              <SettingsSwitch label={text.devicesEnable} checked={saved.enabled} disabled={busy} testId="v3-devices-enable" onChange={(on) => configure({ enabled: on })} />
            </>
          }
        />
        <SettingsLine
          settingId="devices-bind"
          label={text.devicesBind}
          description={(
            <>
              {text.devicesBindDesc}
              {radminMissing ? <SettingsInlineAlert>{text.devicesBindRadminNone}</SettingsInlineAlert> : null}
            </>
          )}
          testId="v3-devices-bind"
          data={{ mode: bindMode }}
          fill
          control={(
            <SettingsSelect<BindMode>
              label={text.devicesBind}
              value={bindMode}
              disabled={busy}
              testId="v3-devices-bind-mode"
              onChange={chooseBind}
              options={[
                { value: 'loopback', label: text.devicesBindLoopback, testId: 'v3-devices-bind-loopback' },
                { value: 'tailscale', label: text.devicesBindTailscale, testId: 'v3-devices-bind-tailscale' },
                { value: 'radmin', label: text.devicesBindRadmin, testId: 'v3-devices-bind-radmin' },
                { value: 'lan', label: text.devicesBindLan, testId: 'v3-devices-bind-lan' }
              ]}
            />
          )}
          subOpen={bindMode === 'lan'}
          sub={(
            <SettingsSubLine
              label={text.devicesBindLanAddress}
              fill={lanChoices.length > 1}
              control={lanChoices.length > 1 ? (
                <SettingsSelect
                  label={text.devicesBindLanAddress}
                  value={saved.bind}
                  disabled={busy}
                  testId="v3-devices-bind-lan-address"
                  options={lanChoices.map((address) => ({ value: address, label: address }))}
                  onChange={(address) => { if (address !== saved.bind) configure({ bind: address }) }}
                />
              ) : (
                <SettingsValue>{bindMode === 'lan' ? saved.bind : ''}</SettingsValue>
              )}
            />
          )}
        />
        {firewallCommand ? (
          <SettingsLine
            settingId="devices-firewall"
            label={t('devices.firewall')}
            testId="v3-devices-firewall"
            data={{ state: typeof firewall === 'string' ? firewall : firewall.ok ? 'done' : firewall.reason }}
            description={(
              <>
                {firewall === 'running' ? t('devices.sshRun.elevate') : typeof firewall === 'object' && !firewall.ok ? null : t('devices.firewallDesc')}
                {typeof firewall === 'object' && !firewall.ok ? (
                  <SettingsInlineAlert testId="v3-devices-firewall-error">{firewallFailure(t, firewall)}</SettingsInlineAlert>
                ) : null}
              </>
            )}
            control={(
              <Button
                variant="outline"
                size="sm"
                disabled={busy || firewall === 'running' || (typeof firewall === 'object' && firewall.ok)}
                data-testid="v3-devices-firewall-allow"
                onClick={() => {
                  setFirewall('running')
                  void window.yan.remote.allowFirewall().then(
                    (result) => { if (alive.current) setFirewall(result) },
                    (cause) => { if (alive.current) setFirewall({ ok: false, reason: 'failed', error: cause instanceof Error ? cause.message : String(cause) }) }
                  )
                }}
              >
                {typeof firewall === 'object' && firewall.ok ? t('devices.firewallDone') : t('devices.firewallAllow')}
              </Button>
            )}
            actions={(
              <Button variant="ghost" size="2xs" aria-expanded={firewallCommandShown} data-testid="v3-devices-firewall-show" onClick={() => setFirewallCommandShown((v) => !v)}>
                {firewallCommandShown ? t('devices.sshHideCommands') : t('devices.sshShowCommands')}
              </Button>
            )}
            body={firewallCommandShown ? (
              <div className="flex items-start gap-2">
                <code className="min-w-0 flex-1 break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs" data-testid="v3-devices-firewall-command">{firewallCommand}</code>
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="v3-devices-firewall-copy"
                  onClick={() => {
                    void navigator.clipboard.writeText(firewallCommand).then(
                      () => setFirewallCopied(true),
                      () => setFirewallCopied(false)
                    )
                  }}
                >
                  {firewallCopied ? t('devices.firewallCopied') : t('devices.firewallCopy')}
                </Button>
              </div>
            ) : undefined}
          />
        ) : null}
        <SettingsLine
          settingId="devices-pair"
          label={text.devicesPair}
          description={joinDescription([text.devicesPairDesc, ...(phoneNeeds ? [phoneNeeds] : []), ...(pairing ? [] : pairHints)])}
          control={pairing ? undefined : (
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !canPair}
              data-testid="v3-devices-pair"
              onClick={() => run(() => window.yan.remote.relayPair())}
            >
              {text.devicesPairStart}
            </Button>
          )}
          body={pairingBody}
        />
      </SettingsCard>

      <SettingsCard title={t('devices.identity')} settingId="devices-identity">
        <SettingsLine
          settingId="devices-reset-identity"
          label={t('devices.resetIdentity')}
          description={t('devices.resetIdentityDesc')}
          control={(
            <Button
              variant="destructive-outline"
              size="sm"
              disabled={busy || !status}
              data-testid="v3-devices-reset-identity"
              onClick={() => void resetIdentity()}
            >
              {t('devices.resetIdentityAction')}
            </Button>
          )}
        />
      </SettingsCard>

      <ControlComputers />

      <SettingsCard title={text.devicesList} description={text.devicesListDesc} settingId="devices-list">
        <DeviceList
          devices={status?.devices ?? []}
          relayClients={status?.relay?.clients ?? []}
          busy={busy}
          text={text}
          lang={lang}
          onRevoke={(id) => run(() => window.yan.remote.revoke(id))}
          onForget={(id) => run(() => window.yan.remote.forget(id))}
          onRelayRevoke={(id) => run(() => window.yan.remote.relayRevoke(id))}
          onRelayForget={(id) => run(() => window.yan.remote.relayForget(id))}
          sshHost={status?.running ? status.host : ''}
          sshPrefix={status?.addresses.find((entry) => entry.address === status.host)?.prefix}
          ssh={status?.ssh}
          onSsh={(id, on) => run(() => window.yan.remote.setSsh(id, on))}
          onDesktop={(id, on) => run(() => window.yan.remote.setDesktop(id, on))}
          onSshRetry={(id) => run(() => window.yan.remote.sshRetry(id))}
        />
      </SettingsCard>

      <SettingsFold label={local.advanced} summary={relay.enabled ? `· ${relayConnected ? t('remote.relayConnected') : t('remote.relayConnecting')}` : undefined} settingId="devices-advanced" testId="v3-devices-advanced">
        <SettingsCard>
          <SettingsLine
            settingId="devices-direct-url"
            label={t('remote.directUrl')}
            description={t('remote.directUrlDesc')}
            fill
            control={(
              <SettingsText
                label={t('remote.directUrl')}
                value={directUrl}
                placeholder="https://my-pc.tailnet.ts.net"
                disabled={busy}
                testId="v3-devices-direct-url"
                onChange={setDirectUrl}
                onCommit={() => {
                  const next = directUrl.trim()
                  if (next !== directUrl) setDirectUrl(next)
                  if (next !== (saved.directUrl ?? '')) configure({ directUrl: next || undefined })
                }}
              />
            )}
          />


          <RelayRows saved={saved} status={status} busy={busy} configure={configure} />
        </SettingsCard>
      </SettingsFold>
    </section>
  )
}

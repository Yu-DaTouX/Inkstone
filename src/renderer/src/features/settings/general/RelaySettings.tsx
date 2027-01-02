import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { useI18n, useT } from '../../../i18n'
import type { RemoteAccessSettings, RemoteAccessStatus, RemoteRelaySettings } from '../../../../../shared/remote-protocol'
import { relayBackups } from '../../../../../shared/relay-addresses'
import { QrCode } from '../../../ui'
import { PrivateBlock } from '../../../ui-coss/private-mask'
import { Badge, Button, SettingsLine, SettingsSubLine, SettingsSwitch, SettingsText } from '../coss/kit'
import { devicesDataText } from './devices-data-text'
import { joinDescription } from './general-model'

const RELAY_PLACEHOLDER = 'https://relay.example.com'

export type RelayPairing = NonNullable<NonNullable<RemoteAccessStatus['relay']>['pairing']>

export function relaySettingsOf(saved: RemoteAccessSettings): RemoteRelaySettings {
  return saved.relay ?? { enabled: false, url: '' }
}

interface RelayRowsProps {
  saved: RemoteAccessSettings
  status: RemoteAccessStatus | null
  busy: boolean
  configure: (patch: Partial<RemoteAccessSettings>) => void
}

export function RelayRows({ saved, status, busy, configure }: RelayRowsProps): ReactElement {
  const t = useT()
  const { lang } = useI18n()
  const text = devicesDataText(lang)
  const relay = relaySettingsOf(saved)
  const [url, setUrl] = useState(relay.url)
  const savedBackups = relay.backups?.join(', ') ?? ''
  const [backups, setBackups] = useState(savedBackups)
  const [webUrl, setWebUrl] = useState(relay.webUrl ?? '')
  const state = status?.relay

  useEffect(() => setBackups(savedBackups), [savedBackups])
  useEffect(() => setUrl(relay.url), [relay.url])
  useEffect(() => setWebUrl(relay.webUrl ?? ''), [relay.webUrl])

  const save = (next: RemoteRelaySettings): void => configure({ relay: { ...next, backups: relayBackups(next.url, backups.split(/[,，]/)) } })
  const commitBackups = (): void => {
    const normalized = relayBackups(url, backups.split(/[,，]/)).join(', ')
    setBackups(normalized)
    if (normalized !== savedBackups) save(relay)
  }
  const commitUrl = (): void => {
    const next = url.trim()
    if (next !== url) setUrl(next)
    if (next !== relay.url) save({ enabled: relay.enabled && !!next, url: next, ...(webUrl.trim() ? { webUrl: webUrl.trim() } : {}) })
  }
  const commitWebUrl = (): void => {
    const next = webUrl.trim()
    if (next !== webUrl) setWebUrl(next)
    if (next !== (relay.webUrl ?? '')) save({ enabled: relay.enabled, url: url.trim(), ...(next ? { webUrl: next } : {}) })
  }
  const needsUrl = !relay.enabled && !url.trim()

  return (
    <SettingsLine
      settingId="devices-relay"
      label={t('remote.relay')}
      description={(
        <>
          {joinDescription([t('remote.relayDesc'), needsUrl && text.relayNeedsUrl])}
          {relay.enabled ? (
            <span className="mt-1.5 flex flex-wrap gap-1">
              {relay.backups?.length ? [relay.url, ...relay.backups].map(address => {
                const route = state?.routes?.find(item => item.url === address)
                let host = address
                try { host = new URL(address).hostname } catch {}
                return (
                  <span key={address} title={route?.detail ?? address}>
                    <Badge variant={route?.connected ? 'success' : 'warning'}>
                      {host} · {route?.connected ? text.relayOnline : text.relayOffline}
                    </Badge>
                  </span>
                )
              }) : state?.connected ? (
                <Badge variant="success">{t('remote.relayConnected')}</Badge>
              ) : (
                <Badge variant="warning">{state?.detail ?? t('remote.relayConnecting')}</Badge>
              )}
            </span>
          ) : null}
        </>
      )}
      control={<SettingsSwitch label={t('remote.relay')} checked={relay.enabled} disabled={busy || needsUrl} testId="v3-relay-enable" onChange={(enabled) => save({ enabled, url: url.trim(), ...(webUrl.trim() ? { webUrl: webUrl.trim() } : {}) })} />}
      sub={(
        <div className={relay.backups?.length
          ? 'flex flex-col gap-2 [&>[data-setting-row]]:grid-cols-[minmax(0,1fr)_65%]'
          : 'flex flex-col gap-2'}>
          <SettingsSubLine
            settingId="devices-relay-url"
            label={t('remote.relayUrl')}
            fill
            control={(
              <SettingsText
                label={t('remote.relayUrl')}
                value={url}
                placeholder={RELAY_PLACEHOLDER}
                disabled={busy}
                testId="v3-relay-url"
                onChange={setUrl}
                onCommit={commitUrl}
              />
            )}
          />
          <SettingsSubLine
            settingId="devices-relay-backups"
            label={text.relayBackups}
            fill
            control={(
              <SettingsText
                label={text.relayBackups}
                value={backups}
                placeholder="https://a.example.com, https://b.example.com"
                disabled={busy}
                testId="v3-relay-backups"
                onChange={setBackups}
                onCommit={commitBackups}
              />
            )}
          />
          <SettingsSubLine
            settingId="devices-relay-web-url"
            label={t('remote.relayWebUrl')}
            fill
            control={(
              <SettingsText
                label={t('remote.relayWebUrl')}
                value={webUrl}
                placeholder={url.trim() ? `${url.trim().replace(/\/+$/, '')}/r/` : 'https://relay.example.com/r/'}
                disabled={busy}
                testId="v3-relay-web-url"
                onChange={setWebUrl}
                onCommit={commitWebUrl}
              />
            )}
          />
        </div>
      )}
    />
  )
}

interface RelayPairingPanelProps {
  pairing: RelayPairing
  secondsLeft: number
  busy: boolean
  onCancel: () => void
}

export function RelayPairingPanel({ pairing, secondsLeft, busy, onCancel }: RelayPairingPanelProps): ReactElement {
  const t = useT()
  const [copied, setCopied] = useState(false)

  useEffect(() => setCopied(false), [pairing.link])

  return (
    <PairingPanel
      testId="v3-relay-pairing"
      qr={(
        <PrivateBlock key={pairing.link} size={144} testId="v3-relay-qr" showLabel={t('devices.showPairQr')} hideLabel={t('devices.hidePairQr')}>
          <QrCode value={pairing.link} title={t('remote.relayQr')} />
        </PrivateBlock>
      )}
    >
      <span className="text-muted-foreground text-xs">{t('remote.relayPhoneHint')}</span>
      <span className="text-muted-foreground text-xs">{t('remote.relayExpires', { seconds: secondsLeft })}</span>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          data-testid="v3-relay-copy"
          onClick={() => {
            void navigator.clipboard.writeText(pairing.link).then(
              () => setCopied(true),
              () => setCopied(false)
            )
          }}
        >
          {copied ? t('remote.relayCopied') : t('remote.relayCopy')}
        </Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={onCancel}>
          {t('remote.pairCancel')}
        </Button>
      </div>
    </PairingPanel>
  )
}

export function PairingPanel({ testId, qr, children }: { testId: string; qr: ReactNode; children: ReactNode }): ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-lg bg-muted p-3" data-testid={testId}>
      {qr}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</div>
    </div>
  )
}

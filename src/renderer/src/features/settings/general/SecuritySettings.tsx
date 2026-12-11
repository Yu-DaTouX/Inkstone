import { useEffect, useState, type ReactElement } from 'react'
import { useI18n, useT } from '../../../i18n'
import { PERMISSION_MODES, normalizePermissionMode, type PermissionMode } from '../../../../../shared/approval'
import type { PinnedNetworkStatus } from '../../../../../shared/ipc'
import { useStore } from '../../../state/store'
import { ConfirmDialog } from '../../../ui'
import { generalText } from './general-text'
import { permissionNeedsConfirm } from './general-model'
import {
  Button,
  SettingsBlockSubLine,
  SettingsCard,
  SettingsEmpty,
  SettingsLine,
  SettingsList,
  SettingsListItem,
  SettingsSegmented,
  SettingsSwitch,
  SettingsValue
} from '../coss/kit'
import { settingsText } from '../settings-text'
import { PiProjectTrustGroup } from './PiNativeSettings'

export interface AllowRootsListProps {
  roots: readonly string[]
  emptyText: string
  removeText: string
  onRemove: (path: string) => void
}

export function AllowRootsList({ roots, emptyText, removeText, onRemove }: AllowRootsListProps): ReactElement {
  if (roots.length === 0) return <SettingsEmpty testId="v3-security-roots-empty">{emptyText}</SettingsEmpty>
  return (
    <SettingsList testId="v3-security-roots">
      {roots.map((path) => (
        <SettingsListItem
          key={path}
          testId="v3-security-root"
          label={path}
          action={
            <Button size="sm" variant="destructive-outline" onClick={() => onRemove(path)}>
              {removeText}
            </Button>
          }
        />
      ))}
    </SettingsList>
  )
}

export function SecuritySettings(): ReactElement {
  const { lang } = useI18n()
  const t = useT()
  const text = generalText(lang)
  const labels = settingsText(lang)
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)
  const removeGuardAllowRoot = useStore((s) => s.removeGuardAllowRoot)
  const mode = normalizePermissionMode(settings?.permissionMode)
  const outside = settings?.guardOutsideWrites === true
  const roots = settings?.guardAllowRoots ?? []
  const [confirmAll, setConfirmAll] = useState(false)
  const [network, setNetwork] = useState<PinnedNetworkStatus | null>(null)

  useEffect(() => {
    let alive = true
    const load = (): void => {
      if (document.visibilityState !== 'visible') return
      void window.yan.pinnedNetwork
        .status()
        .then((value) => {
          if (alive) setNetwork(value)
        })
        .catch(() => undefined)
    }
    load()
    const id = window.setInterval(load, 5000)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [])

  const guardStatus = network?.guard.status
  const guardOff = guardStatus === 'failed' || guardStatus === 'system-proxy'
  const guardValue = !network
    ? ''
    : guardStatus === 'starting'
      ? t('security.networkStarting')
      : guardStatus === 'ready'
        ? t('security.networkReady')
        : guardOff
          ? t('security.networkUnavailable')
          : t('security.networkIdle')

  const apply = (next: PermissionMode): void => {
    void patchSettings({ permissionMode: next })
  }

  return (
    <section className="flex min-w-0 flex-col gap-6" data-testid="v3-security-settings">
      <SettingsCard title={labels.groupSecurityPermissions}>
        <SettingsLine
          settingId="security-permission-mode"
          label={text.securityMode}
          description={mode === 'all' ? text.securityModeAllDesc : text.securityModeDangerDesc}
          fill
          control={
            <SettingsSegmented
              label={text.securityMode}
              value={mode}
              options={PERMISSION_MODES.map((item) => ({
                value: item,
                label: item === 'danger' ? text.securityModeDanger : text.securityModeAll,
                testId: `v3-security-mode-${item}`
              }))}
              onChange={(value) => {
                if (value === mode) return
                if (permissionNeedsConfirm(value)) setConfirmAll(true)
                else apply(value)
              }}
            />
          }
        />
        <SettingsLine
          settingId="security-outside-writes"
          label={text.securityOutside}
          description={mode === 'all' ? text.securityOutsideDisabled : text.securityOutsideDesc}
          control={
            <SettingsSwitch
              label={text.securityOutside}
              checked={outside}
              disabled={mode === 'all'}
              onChange={(on) => void patchSettings({ guardOutsideWrites: on })}
              testId="v3-security-outside"
            />
          }
          sub={
            <SettingsBlockSubLine settingId="security-allow-roots" label={text.securityAllowRoots}>
              <span className="-mt-1.5 text-muted-foreground text-xs">{text.securityAllowRootsDesc}</span>
              <AllowRootsList
                roots={roots}
                emptyText={text.securityAllowRootsEmpty}
                removeText={text.securityAllowRootsRemove}
                onRemove={(path) => void removeGuardAllowRoot(path)}
              />
            </SettingsBlockSubLine>
          }
        />
      </SettingsCard>
      <SettingsCard title={t('security.networkGroup')} settingId="security-network">
        <SettingsLine
          settingId="security-network-guard"
          label={t('security.networkGuard')}
          description={network && guardOff ? t('security.networkOff', { reason: network.guard.reason || guardStatus }) : undefined}
          control={
            <SettingsValue testId="v3-security-network-guard" status={guardStatus ?? 'loading'}>
              {guardValue}
            </SettingsValue>
          }
        />
        {network && network.routing.upstream > 0 ? (
          <SettingsLine
            settingId="security-network-upstream"
            label={t('security.networkUpstream')}
            description={t('security.networkUpstreamDesc', {
              count: String(network.routing.upstream),
              host: network.routing.lastUpstream || '—'
            })}
            control={<SettingsValue testId="v3-security-network-upstream">{network.routing.lastUpstream || '—'}</SettingsValue>}
          />
        ) : null}
        {network && network.routing.unsupported > 0 ? (
          <SettingsLine
            settingId="security-network-socks"
            label={t('security.networkSocks')}
            description={t('security.networkSocksDesc', { count: String(network.routing.unsupported) })}
            control={<SettingsValue testId="v3-security-network-socks">{network.routing.unsupported}</SettingsValue>}
          />
        ) : null}
      </SettingsCard>

      <PiProjectTrustGroup title={labels.groupSecurityProjects} />

      <ConfirmDialog
        overlayClassName="settings-confirm-overlay"
        isOpen={confirmAll}
        onOpenChange={setConfirmAll}
        title={text.securityAllConfirmTitle}
        description={text.securityAllConfirmBody}
        tone="danger"
        cancelLabel={text.cancel}
        confirmLabel={text.securityAllConfirmContinue}
        confirmTestId="v3-security-all-confirm"
        onConfirm={() => apply('all')}
      />
    </section>
  )
}

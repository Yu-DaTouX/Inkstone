import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { useT } from '../../../i18n'
import type { RemoteComputerView } from '../../../../../shared/remote-control'
import { useStore } from '../../../state/store'
import { subscribePush } from '../../../state/push-subscription'
import { remoteSurface, useRightPanel } from '../../../state/right-panel'
import { Badge, Button, Input, SettingsAlert, SettingsCard, SettingsEmpty, SettingsLine } from '../coss/kit'
import { useConfirm } from '../capabilities/confirm'
import { LearnMore } from './LearnMore'

export function openRemoteComputer(computer: Pick<RemoteComputerView, 'id' | 'computerName'>): void {
  useRightPanel.getState().open(remoteSurface(computer.id, computer.computerName))
  useStore.getState().closeSettings()
}

function stateLabel(t: ReturnType<typeof useT>, state: RemoteComputerView['state']): string {
  if (state === 'online') return t('devices.controlOnline')
  if (state === 'offline') return t('devices.controlOffline')
  if (state === 'revoked') return t('devices.controlRevoked')
  return t('devices.controlUnknown')
}

// 「控制其他电脑」：粘贴对方的配对链接；中转隧道由主进程在后台连着，这里只列状态和入口
export function ControlComputers(): ReactElement {
  const t = useT()
  const confirm = useConfirm()
  const [computers, setComputers] = useState<RemoteComputerView[]>([])
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const reload = useCallback(async () => {
    try {
      setComputers(await window.yan.remote.computers())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void reload()
    return subscribePush('remote-computers', () => { void reload() })
  }, [reload])

  const run = async (key: string, action: () => Promise<void>): Promise<void> => {
    setBusy(key)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
      void reload()
    }
  }

  const pair = (): Promise<void> => run('pair', async () => {
    const res = await window.yan.remote.pairComputer(link.trim())
    if (!res.ok) {
      setError(res.error ?? t('devices.controlPairFailed'))
      return
    }
    setLink('')
    if (res.computer) setNotice(t('devices.controlPaired', { name: res.computer.computerName }))
  })

  const openSsh = (computer: RemoteComputerView): Promise<void> => run(`ssh:${computer.id}`, async () => {
    const res = await window.yan.remote.openComputerSsh(computer.id)
    if (res.ok) return
    if (res.code === 'no-client') {
      const install = await window.yan.remote.installSshClient()
      if (install.ok) {
        const again = await window.yan.remote.openComputerSsh(computer.id)
        if (!again.ok) setError(again.error ?? again.command ?? t('devices.controlSshFailed'))
        return
      }
      setError(install.error ?? t('devices.controlSshNoClient'))
      return
    }
    setError(res.command ? `${res.error ?? t('devices.controlSshFailed')}\n${res.command}` : res.error ?? t('devices.controlSshFailed'))
  })

  const remove = async (computer: RemoteComputerView): Promise<void> => {
    const ok = await confirm({
      title: t('devices.controlRemoveTitle', { name: computer.computerName }),
      body: t('devices.controlRemoveBody'),
      confirmLabel: t('devices.controlRemove'),
      tone: 'danger'
    })
    if (!ok) return
    await run(`rm:${computer.id}`, async () => {
      await window.yan.remote.removeComputer(computer.id)
    })
  }

  return (
    <SettingsCard title={t('devices.control')} description={<>{t('devices.controlDesc')}<LearnMore testId="v3-devices-control-more">{t('devices.controlDescMore')}</LearnMore></>} settingId="devices-control">
      <SettingsLine
        settingId="devices-control-pair"
        label={t('devices.controlPair')}
        description={t('devices.controlPairDesc')}
        fill
        control={(
          <div className="flex w-full gap-2">
            <Input
              size="sm"
              className="min-w-0 flex-1"
              value={link}
              placeholder={t('devices.controlPairPlaceholder')}
              data-testid="v3-devices-control-link"
              onValueChange={setLink}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && link.trim() && !busy) void pair()
              }}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!link.trim() || busy !== null}
              data-testid="v3-devices-control-pair"
              onClick={() => void pair()}
            >
              {t('devices.controlPairAction')}
            </Button>
          </div>
        )}
      />
      {error ? <div className="px-4 py-3"><SettingsAlert tone="error"><span className="whitespace-pre-wrap">{error}</span></SettingsAlert></div> : null}
      {notice ? <div className="px-4 py-3"><SettingsAlert tone="success">{notice}</SettingsAlert></div> : null}
      {computers.length === 0 ? (
        <div className="px-4 py-3">
          <SettingsEmpty testId="v3-devices-control-empty">{t('devices.controlEmpty')}</SettingsEmpty>
        </div>
      ) : computers.map((computer) => (
        <SettingsLine
          key={computer.id}
          settingId={`devices-control-${computer.id}`}
          testId="v3-devices-control-item"
          label={(
            <span className="inline-flex items-center gap-2">
              {computer.computerName}
              <Badge variant={computer.state === 'online' ? 'success' : 'outline'}>{stateLabel(t, computer.state)}</Badge>
            </span>
          )}
          description={[
            computer.via === 'relay' ? t('devices.controlViaRelay') : computer.via === 'direct' ? t('devices.controlViaDirect') : '',
            computer.ssh ? `ssh ${computer.ssh.alias}` : '',
            computer.error ?? ''
          ].filter(Boolean).join(' · ')}
          actions={(
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={computer.state === 'revoked'}
                data-testid="v3-devices-control-view"
                onClick={() => openRemoteComputer(computer)}
              >
                {t('devices.controlView')}
              </Button>
              {computer.ssh ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy !== null}
                  data-testid="v3-devices-control-ssh"
                  onClick={() => void openSsh(computer)}
                >
                  {t('devices.controlSsh')}
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                disabled={busy !== null}
                data-testid="v3-devices-control-refresh"
                onClick={() => void run(`refresh:${computer.id}`, async () => { await window.yan.remote.refreshComputer(computer.id) })}
              >
                {t('devices.controlRefresh')}
              </Button>
              <Button
                variant="destructive-outline"
                size="sm"
                disabled={busy !== null}
                data-testid="v3-devices-control-remove"
                onClick={() => void remove(computer)}
              >
                {t('devices.controlRemove')}
              </Button>
            </div>
          )}
        />
      ))}
    </SettingsCard>
  )
}

import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { useT } from '../../../i18n'
import type { RemoteComputerView } from '../../../../../shared/remote-control'
import { subscribePush } from '../../../state/push-subscription'
import { openRemoteComputer } from '../../../state/open-remote-computer'
import { Badge, Button, Input, SettingsAlert, SettingsCard, SettingsEmpty, SettingsLine } from '../coss/kit'
import { useConfirm } from '../capabilities/confirm'
import { LearnMore } from './LearnMore'

export { openRemoteComputer }

function stateLabel(t: ReturnType<typeof useT>, { state, linuxHost, checking }: RemoteComputerView): string {
  if (checking) return t('devices.linuxChecking')
  if (linuxHost) return state === 'online' ? t('devices.linuxReady') : state === 'offline' ? t('devices.linuxFailed') : 'Linux · SSH'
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
  const [linuxHost, setLinuxHost] = useState('')
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null)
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

  const addLinux = (): Promise<void> => run('linux', async () => {
    await window.yan.remote.saveComputer('', '', linuxHost.trim())
    setLinuxHost('')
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

  const saveName = (computer: RemoteComputerView): Promise<void> => run('rename', async () => {
    if (editing?.id !== computer.id) return
    await window.yan.remote.saveComputer(computer.id, editing.name.trim(), computer.linuxHost)
    setEditing(null)
  })

  const remove = async (computer: RemoteComputerView): Promise<void> => {
    const ok = await confirm({
      title: t('devices.controlRemoveTitle', { name: computer.computerName }),
      body: t(computer.linuxHost ? 'devices.linuxRemove' : 'devices.controlRemoveBody'),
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
        block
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
      <SettingsLine
        block
        label={t('devices.linux')}
        description={t('devices.linuxDesc')}
        fill
        control={(
          <div className="flex w-full gap-2">
            <Input size="sm" data-testid="v3-linux-host" className="min-w-0 flex-1" aria-label={t('devices.linux')} placeholder="devbox" value={linuxHost} onValueChange={setLinuxHost}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && linuxHost.trim() && !busy) void addLinux()
              }} />
            <Button size="sm" data-testid="v3-linux-add" variant="outline" disabled={busy !== null || !linuxHost.trim()} onClick={() => void addLinux()}>{t('devices.linuxAdd')}</Button>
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
          block
          key={computer.id}
          settingId={`devices-control-${computer.id}`}
          testId="v3-devices-control-item"
          label={(
            <span className="inline-flex max-w-full flex-wrap items-center gap-2">
              <span className="break-all">{computer.nickname || computer.computerName}</span>
              <Badge variant={computer.state === 'online' ? 'success' : 'outline'}>{stateLabel(t, computer)}</Badge>
            </span>
          )}
          description={[
            computer.nickname ? computer.computerName : '',
            computer.system ?? '',
            computer.desktop ? t('devices.desktopGranted') : '',
            computer.via === 'relay' ? t('devices.controlViaRelay') : computer.via === 'direct' ? t('devices.controlViaDirect') : '',
            computer.ssh ? `ssh ${computer.ssh.alias}` : '',
            computer.error ?? ''
          ].filter(Boolean).join(' · ')}
          actions={editing?.id === computer.id ? (
            <div className="flex flex-wrap gap-2">
              <Input size="sm" className="min-w-0 flex-1" autoFocus maxLength={60} aria-label={t('devices.localName')} placeholder={t('devices.localNameHint')} value={editing.name}
                onValueChange={name => setEditing({ id: computer.id, name })}
                onKeyDown={event => {
                  // Esc 只退出改备注；继续冒泡会连设置窗口一起关掉
                  if (event.key === 'Escape') event.stopPropagation()
                  if (event.nativeEvent.isComposing || busy) return
                  if (event.key === 'Enter') void saveName(computer)
                  if (event.key === 'Escape') setEditing(null)
                }} />
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void saveName(computer)}>{t('localLaunch.save')}</Button>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setEditing(null)}>{t('ui.cancel')}</Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" data-testid="v3-computer-rename" variant="outline" disabled={busy !== null} onClick={() => setEditing({ id: computer.id, name: computer.nickname || '' })}>{t('devices.localName')}</Button>
              {!computer.linuxHost && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={computer.state === 'revoked'}
                  data-testid="v3-devices-control-view"
                  onClick={() => openRemoteComputer(computer)}
                >
                  {t('devices.controlView')}
                </Button>
              )}
              {computer.ssh || computer.linuxHost ? (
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

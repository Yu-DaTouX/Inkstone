import { useState, type ReactElement } from 'react'
import { useT } from '../../../i18n'
import type { RemoteDeviceRecord, RemoteSshJob, RemoteSshJobReason, RemoteSshStatus } from '../../../../../shared/remote-protocol'
import { remoteSshRemoveCommand, remoteSshSetup, type RemoteSshPlatform } from '../../../../../shared/remote-ssh'
import { Button, SettingsSwitch } from '../coss/kit'
import { useConfirm } from '../capabilities/confirm'
import { ShieldAlert } from '../../../ui/icons'
import { LearnMore } from './LearnMore'

// 配对设备的「SSH 完全控制」附加开关。Windows 上打开后一键配置（经一次管理员确认），关掉或吊销时同样清理；
// 一键配置不成、或不是 Windows 时，给出可复制的命令让用户自己运行

export function sshPlatformOf(userAgent: string): RemoteSshPlatform {
  if (/Windows/i.test(userAgent)) return 'windows'
  if (/Mac/i.test(userAgent)) return 'mac'
  return 'linux'
}

function CommandBlock({ label, note, command, testId }: { label: string; note?: string; command: string; testId: string }): ReactElement {
  const t = useT()
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <span className="text-foreground text-xs">{label}</span>
      {note ? <span className="text-muted-foreground text-xs">{note}</span> : null}
      <div className="flex items-start gap-2">
        <pre className="m-0 min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs">{command}</pre>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void navigator.clipboard.writeText(command).then(
              () => setCopied(true),
              () => setCopied(false)
            )
          }}
        >
          {copied ? t('devices.sshCopied') : t('devices.sshCopy')}
        </Button>
      </div>
    </div>
  )
}

const STEP_KEYS = {
  detect: 'devices.sshRun.detect',
  elevate: 'devices.sshRun.elevate',
  install: 'devices.sshRun.install',
  'install-msi': 'devices.sshRun.install-msi',
  start: 'devices.sshRun.start',
  key: 'devices.sshRun.key',
  firewall: 'devices.sshRun.firewall',
  service: 'devices.sshRun.service'
} as const

const FAIL_KEYS: Record<RemoteSshJobReason, 'devices.sshFail.declined' | 'devices.sshFail.not-elevated' | 'devices.sshFail.install-failed' | 'devices.sshFail.foreign-sshd' | 'devices.sshFail.pubkey-off' | 'devices.sshFail.keys-file' | 'devices.sshFail.no-range' | 'devices.sshFail.unsupported' | 'devices.sshFail.failed'> = {
  declined: 'devices.sshFail.declined',
  'not-elevated': 'devices.sshFail.not-elevated',
  'install-failed': 'devices.sshFail.install-failed',
  'foreign-sshd': 'devices.sshFail.foreign-sshd',
  'pubkey-off': 'devices.sshFail.pubkey-off',
  'keys-file': 'devices.sshFail.keys-file',
  'no-range': 'devices.sshFail.no-range',
  unsupported: 'devices.sshFail.unsupported',
  failed: 'devices.sshFail.failed'
}

function JobLine({ job }: { job: RemoteSshJob }): ReactElement | null {
  const t = useT()
  if (job.phase === 'running') {
    const step = (job.step && job.step in STEP_KEYS ? job.step : 'detect') as keyof typeof STEP_KEYS
    const text = step === 'key' && job.action === 'disable' ? t('devices.sshStepRemoveKey') : t(STEP_KEYS[step])
    return <span className="text-muted-foreground text-xs" data-testid="v3-device-ssh-progress" data-step={step}>{text}</span>
  }
  if (job.phase === 'failed') {
    const reason = job.reason ?? 'failed'
    const lead = job.action === 'disable' ? t('devices.sshCleanupFailed') : ''
    const message = job.keyRemoved
      ? [job.step === 'service' ? t('devices.sshCleanupService') : t('devices.sshCleanupSystem'), job.error]
      : [lead, t(FAIL_KEYS[reason], { error: job.error ?? '' })]
    return (
      <span className="text-destructive text-xs" data-testid="v3-device-ssh-error" data-reason={reason}>
        {message.filter(Boolean).join(' ')}
      </span>
    )
  }
  return null
}

export function DeviceSsh({
  device,
  host,
  prefix,
  platform,
  busy,
  ssh,
  onToggle,
  onDesktop,
  onRetry
}: {
  device: RemoteDeviceRecord
  host: string
  prefix?: number
  platform: RemoteSshPlatform
  busy: boolean
  ssh?: RemoteSshStatus
  onToggle: (on: boolean) => void
  onDesktop?: (on: boolean) => void
  onRetry?: () => void
}): ReactElement | null {
  const t = useT()
  const confirm = useConfirm()
  const [showCommands, setShowCommands] = useState(false)
  if (device.kind === 'viewer') return null
  const active = device.revokedAt === null
  const key = device.sshPublicKey
  // 手机和浏览器不会交公钥，只有砚桌面端在「控制其他电脑」里配对时会；没公钥的设备不显示这一块
  if (!key) return null
  const auto = !!ssh?.auto
  const job = ssh?.jobs.find((item) => item.deviceId === device.id) ?? null
  const provisioned = !!ssh?.provisioned.includes(device.id)
  const running = job?.phase === 'running'
  const failed = job?.phase === 'failed'
  // 重启后任务已丢失，但关掉开关的设备仍有清理记录；重试不能要求用户重新授权。
  const pendingCleanup = auto && provisioned && !job && (!active || !device.ssh)
  const statusLine = job ? <JobLine job={job} /> : pendingCleanup ? (
    <span className="text-destructive text-xs">{t('devices.sshCleanupPending')}</span>
  ) : null
  const remove = job?.keyRemoved ? null : remoteSshRemoveCommand(platform, device.id)
  const removeNote = platform === 'windows' ? t('devices.sshRemoveWindows') : t('devices.sshRemoveDesc')
  const removeBlock = remove ? <CommandBlock label={t('devices.sshRemove')} note={removeNote} command={remove} testId="v3-device-ssh-remove" /> : null
  const retry = onRetry ? (
    <Button variant="outline" size="sm" disabled={busy || running} onClick={onRetry} data-testid="v3-device-ssh-retry">
      {t('devices.sshRetry')}
    </Button>
  ) : null

  // 吊销了的设备：一键配置过的显示清理进度；手动模式只给删除命令
  if (!active) {
    if (auto && !provisioned && !job) return null
    return (
      <div className="flex flex-col gap-2" data-testid="v3-device-ssh-revoked">
        {statusLine}
        {failed || pendingCleanup ? <div className="flex gap-2">{retry}</div> : null}
        {!auto || failed ? removeBlock : null}
      </div>
    )
  }

  const setup = remoteSshSetup({ platform, publicKey: key, deviceId: device.id, host, prefix })
  // 手动模式：开着就给配置命令、关着就给删除命令；一键配置失败时可以展开同样的命令
  const manual = !auto || (failed && showCommands)

  const toggle = async (on: boolean): Promise<void> => {
    if (!on) {
      onToggle(false)
      return
    }
    const yes = await confirm({
      title: t('devices.sshConfirmTitle', { name: device.name }),
      body: t('devices.sshConfirmBody'),
      detail: auto ? t('devices.sshConfirmDetail') : t('devices.sshConfirmDetailManual'),
      confirmLabel: t('devices.sshConfirmAction'),
      tone: 'danger'
    })
    if (yes) onToggle(true)
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border px-3 py-2" data-testid="v3-device-ssh" data-on={device.ssh ? 'true' : 'false'}>
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-1.5 font-medium text-foreground text-sm">
            <ShieldAlert className="size-3.5 text-destructive" aria-hidden />
            {t('devices.ssh')}
          </span>
          <span className="text-muted-foreground text-xs">
            {t('devices.sshDesc')}
            <LearnMore testId="v3-device-ssh-more">{t('devices.sshDescMore')}</LearnMore>
          </span>
        </div>
        <SettingsSwitch
          label={t('devices.ssh')}
          checked={!!device.ssh}
          disabled={busy || running}
          testId="v3-device-ssh-switch"
          onChange={(on) => void toggle(on)}
        />
      </div>
      {platform === 'windows' && device.ssh && device.tunnelClientId && onDesktop ? (
        <div className="flex items-center gap-3 border-t border-border pt-2">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm font-medium">{t('devices.desktop')}</span>
            <span className="text-muted-foreground text-xs">{t('devices.desktopHint')}</span>
          </div>
          <SettingsSwitch label={t('devices.desktop')} checked={!!device.desktop} disabled={busy} testId="v3-device-desktop-switch"
            onChange={async (on) => {
              if (!on || await confirm({ title: t('devices.desktop'), body: t('devices.desktopBody', { name: device.name }), confirmLabel: t('devices.sshConfirmAction'), tone: 'danger' })) onDesktop(on)
            }} />
        </div>
      ) : null}
      {statusLine}
      {pendingCleanup ? <div className="flex gap-2">{retry}</div> : null}
      {auto && device.ssh && provisioned && !running && !failed ? (
        <span className="text-foreground text-xs" data-testid="v3-device-ssh-ready">{t('devices.sshReady')}</span>
      ) : null}
      {job?.warning ? <span className="text-muted-foreground text-xs">{t(job.warning === 'listen' ? 'devices.sshListenWarning' : 'devices.sshKeptService')}</span> : null}
      {failed ? (
        <div className="flex gap-2">
          {retry}
          {job?.reason === 'install-failed' && platform === 'windows' ? (
            <Button variant="outline" size="sm" onClick={() => void window.yan.remote.openOptionalFeatures()} data-testid="v3-device-ssh-optional-features">
              {t('devices.sshOpenOptionalFeatures')}
            </Button>
          ) : null}
          {!job.keyRemoved ? (
            <Button variant="ghost" size="sm" onClick={() => setShowCommands((v) => !v)} data-testid="v3-device-ssh-show-commands">
              {showCommands ? t('devices.sshHideCommands') : t('devices.sshShowCommands')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {manual && device.ssh && setup ? (
        <div className="flex flex-col gap-2">
          <span className="text-muted-foreground text-xs">{platform === 'windows' ? t('devices.sshSteps') : t('devices.sshStepsPosix')}</span>
          {setup.install ? (
            <CommandBlock label={platform === 'mac' ? t('devices.sshStepInstallMac') : t('devices.sshStepInstall')} command={setup.install} testId="v3-device-ssh-install" />
          ) : (
            <span className="text-foreground text-xs">{t('devices.sshStepInstallLinux')}</span>
          )}
          <CommandBlock
            label={t('devices.sshStepKey')}
            note={[platform === 'windows' ? t('devices.sshStepKeyNonAdmin') : '', setup.limitedToNetwork ? '' : t('devices.sshNoRange')].filter(Boolean).join(' ') || undefined}
            command={setup.addKey}
            testId="v3-device-ssh-key"
          />
          {setup.firewall ? <CommandBlock label={t('devices.sshStepFirewall')} command={setup.firewall} testId="v3-device-ssh-firewall" /> : null}
        </div>
      ) : null}
      {manual && !device.ssh ? removeBlock : null}
    </div>
  )
}

import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useI18n, useT } from '../../../i18n'
import { BUILD_INFO, formatBuildTime } from '../../../../../shared/build-info'
import type { AppUpdateStatus } from '../../../../../shared/app-update'
import { useStore } from '../../../state/store'
import { Button, ConfirmDialog, Notice, ProgressBar, Switch } from '../../../ui'
import { settingsText } from '../settings-text'
import { generalText, type GeneralText } from './general-text'
import { piSourceLabel, updatePercent, updateStatusDetail } from './general-model'
import { SettingsGroup, SettingsRow } from '../root/controls'
import { FrictionSetting } from '../../friction/FrictionSetting'
import { LoginStartupSetting } from './LoginStartupSetting'

const PHASE_TEXT: Record<AppUpdateStatus['phase'], keyof GeneralText> = {
  idle: 'aboutPhaseIdle',
  checking: 'aboutPhaseChecking',
  current: 'aboutPhaseCurrent',
  available: 'aboutPhaseAvailable',
  downloading: 'aboutPhaseDownloading',
  downloaded: 'aboutPhaseDownloaded',
  error: 'aboutPhaseError',
  manual: 'aboutPhaseManual'
}

export interface AboutSettingsProps {
  onShowOnboarding?: () => void
}

export function AboutSettings({ onShowOnboarding }: AboutSettingsProps = {}): ReactElement {
  const { lang } = useI18n()
  const text = generalText(lang)
  const t = useT()
  const settingsCopy = settingsText(lang)
  const piInfo = useStore((s) => s.piInfo)
  const redetectPi = useStore((s) => s.redetectPi)
  const openBrowser = useStore((s) => s.openBrowser)
  const [status, setStatus] = useState<AppUpdateStatus | null>(null)
  const [detecting, setDetecting] = useState(false)
  const [confirmInstall, setConfirmInstall] = useState(false)
  const [error, setError] = useState('')
  const [installRequested, setInstallRequested] = useState(false)
  const [logsDir, setLogsDir] = useState('')
  const installStage = status?.installing ?? (installRequested ? 'backup' : undefined)
  const downloading = status?.phase === 'downloading'
  const fastPoll = downloading || installStage !== undefined
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    const refresh = (): void => {
      if (document.visibilityState !== 'visible') return
      void window.yan.appUpdate
        .status()
        .then((value) => {
          if (alive.current) setStatus(value)
        })
        .catch((cause) => {
          if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
        })
    }
    refresh()
    const id = window.setInterval(refresh, fastPoll ? 1000 : 5000)
    return () => {
      alive.current = false
      window.clearInterval(id)
    }
  }, [fastPoll])

  useEffect(() => {
    void window.yan.logsDir().then((dir) => {
      if (alive.current) setLogsDir(dir)
    }).catch(() => undefined)
  }, [])

  const openLogs = (): void => {
    setError('')
    void window.yan.logsDir()
      .then((dir) => window.yan.openPath(dir))
      .then((result) => {
        if (!result.ok && alive.current) setError(result.error ?? '')
      })
      .catch((cause) => {
        if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
      })
  }

  const act = (action: 'check' | 'download'): void => {
    setError('')
    const pending = action === 'check' ? window.yan.appUpdate.check() : window.yan.appUpdate.download()
    void pending
      .then((value) => {
        if (alive.current) setStatus(value)
      })
      .catch((cause) => {
        if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
      })
  }

  const install = (): void => {
    setConfirmInstall(false)
    if (installStage) return
    setError('')
    setInstallRequested(true)
    void window.yan.appUpdate
      .install()
      .then(async (result) => {
        if (!result.ok && alive.current) setError(result.error ?? '')
        const next = await window.yan.appUpdate.status()
        if (alive.current) setStatus(next)
      })
      .catch((cause) => {
        if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (alive.current) setInstallRequested(false)
      })
  }

  const redetect = async (): Promise<void> => {
    setDetecting(true)
    try {
      await redetectPi()
    } finally {
      if (alive.current) setDetecting(false)
    }
  }

  const phase = !status
    ? text.aboutPhaseIdle
    : status.phase === 'error' && status.failedStage === 'download'
      ? text.aboutPhaseDownloadError
      : status.phase === 'error' && status.failedStage === 'install'
        ? text.aboutPhaseInstallError
        : text[PHASE_TEXT[status.phase]]
  const hasStatusError = !installStage && (status?.phase === 'error' || (status?.phase === 'downloaded' && !!status.error))
  const retryableDownload = status?.phase === 'error' && status.failedStage === 'download' && !!status.latest
  const detail = updateStatusDetail(status)
  const percent = updatePercent(status)
  const installText = installStage === 'restart' ? t('settings.about.installRestart') : t('settings.about.installBackup')
  const installStep = installStage === 'restart' ? 2 : 1

  return (
    <section className="settings-section" data-testid="v3-about-settings">
      {error ? (
        <Notice tone="fail" compact>
          {error}
        </Notice>
      ) : null}

      <SettingsGroup title={settingsCopy.groupAboutApp}>
        <SettingsRow
          settingId="about-version"
          label={text.aboutVersion}
          description={`${text.aboutBuild} ${formatBuildTime(BUILD_INFO.buildTime) || '—'}${
            BUILD_INFO.buildHash ? ` · ${BUILD_INFO.buildHash}` : ''
          }`}
        >
          <span className="settings-value" data-testid="v3-about-version">
            {BUILD_INFO.version || '—'}
          </span>
        </SettingsRow>

        <SettingsRow
          settingId="about-update-check"
          label={text.aboutUpdates}
          description={
            <>
              <span data-testid="v3-about-update-state" className={hasStatusError ? 'settings-row__desc--error' : undefined}>
                {installStage
                  ? `${installText} · ${t('settings.about.installStep', { n: installStep })}`
                  : detail
                    ? `${phase} · ${detail}`
                    : phase}
              </span>
              {installStage ? (
                <ProgressBar
                  aria-label={installText}
                  isIndeterminate
                  tone="run"
                  className="about-update-progress"
                  data-testid="v3-about-update-install-progress"
                  data-stage={installStage}
                />
              ) : percent !== null ? (
                <ProgressBar aria-label={text.aboutPhaseDownloading} value={percent} className="about-update-progress" data-testid="v3-about-update-progress" />
              ) : null}
            </>
          }
        >
          {status?.phase === 'manual' ? (
            <Button
              variant="secondary"
              onPress={() => {
                if (status.releaseUrl) void openBrowser(status.releaseUrl)
              }}
            >
              {text.aboutUpdateReleases}
            </Button>
          ) : null}
          {status?.phase === 'available' || retryableDownload ? (
            <Button variant="secondary" onPress={() => act('download')}>
              {retryableDownload ? text.aboutUpdateRetryDownload : text.aboutUpdateDownload}
            </Button>
          ) : null}
          {status?.phase === 'downloaded' || installStage ? (
            <Button
              variant="primary"
              isDisabled={installStage !== undefined}
              data-testid="v3-about-update-install"
              onPress={() => setConfirmInstall(true)}
            >
              {installStage ? t('settings.about.installing') : text.aboutUpdateInstall}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            isDisabled={!status || installStage !== undefined || status.phase === 'checking' || status.phase === 'downloading'}
            data-testid="v3-about-update-check"
            onPress={() => act('check')}
          >
            {text.aboutUpdateCheck}
          </Button>
        </SettingsRow>

        <SettingsRow
          settingId="about-update-auto"
          label={text.aboutUpdateAuto}
          description={status?.portable ? text.aboutUpdateAutoPortableDesc : text.aboutUpdateAutoDesc}
        >
          <Switch
            aria-label={text.aboutUpdateAuto}
            isSelected={status?.portable ? false : (status?.automatic ?? true)}
            isDisabled={!status || status.portable === true}
            onChange={(on) => {
              void window.yan.appUpdate
                .automatic(on)
                .then((value) => {
                  if (alive.current) setStatus(value)
                })
                .catch((cause) => {
                  if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
                })
            }}
            data-testid="v3-about-update-auto"
          />
        </SettingsRow>
        <LoginStartupSetting />
      </SettingsGroup>

      <SettingsGroup title={settingsCopy.groupAboutMore}>
        <SettingsRow
          settingId="about-pi-redetect"
          label={text.aboutPi}
          description={
            <>
              {text.aboutPiDesc} {piSourceLabel(piInfo?.source)} · {piInfo?.version ?? '—'}
              {piInfo?.error ? <span className="settings-row__line settings-row__desc--error">{piInfo.error}</span> : null}
            </>
          }
        >
          <Button variant="secondary" isDisabled={detecting} data-testid="v3-about-pi-redetect" onPress={() => void redetect()}>
            {detecting ? text.aboutRedetecting : text.aboutRedetect}
          </Button>
        </SettingsRow>

        <SettingsRow
          settingId="about-repository"
          label={text.aboutOpenSource}
          description={<span className="settings-path">{BUILD_INFO.repositoryUrl || '—'}</span>}
        >
          <Button
            variant="secondary"
            isDisabled={!BUILD_INFO.repositoryUrl}
            data-testid="v3-about-repo"
            onPress={() => {
              if (BUILD_INFO.repositoryUrl) void openBrowser(BUILD_INFO.repositoryUrl)
            }}
          >
            {text.aboutOpen}
          </Button>
        </SettingsRow>

        <SettingsRow
          settingId="about-logs"
          label={text.aboutLogs}
          description={
            <>
              {text.aboutLogsDesc}
              {logsDir ? <span className="settings-row__line settings-path" data-testid="v3-about-logs-dir">{logsDir}</span> : null}
            </>
          }
        >
          <Button variant="secondary" data-testid="v3-about-logs-open" onPress={openLogs}>
            {text.aboutLogsOpen}
          </Button>
        </SettingsRow>

        {onShowOnboarding ? (
          <SettingsRow
            settingId="about-onboarding"
            label={settingsCopy.onboardingTitle}
            description={settingsCopy.onboardingDesc}
          >
            <Button variant="secondary" data-testid="v3-about-onboarding" onPress={onShowOnboarding}>
              {settingsCopy.onboardingAction}
            </Button>
          </SettingsRow>
        ) : null}
        <FrictionSetting />
      </SettingsGroup>

      <ConfirmDialog
        overlayClassName="settings-confirm-overlay"
        isOpen={confirmInstall}
        onOpenChange={setConfirmInstall}
        title={text.aboutUpdateInstall}
        description={text.aboutUpdateInstallConfirm}
        cancelLabel={text.cancel}
        confirmLabel={text.aboutUpdateInstall}
        confirmTestId="v3-about-update-install-confirm"
        closeOnConfirm={false}
        onConfirm={install}
      />
    </section>
  )
}

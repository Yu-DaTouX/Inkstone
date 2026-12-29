import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useI18n, useT } from '../../../i18n'
import { BUILD_INFO, formatBuildTime } from '../../../../../shared/build-info'
import { displayVersion } from '../../../../../shared/app-version'
import { updateChangedText, type AppUpdateStatus } from '../../../../../shared/app-update'
import { useStore } from '../../../state/store'
import { manualUpdateStatus } from '../../update/update-watch'
import { SettingsConfirm } from '../coss/dialogs'
import { ExternalLink } from '../../../ui/icons'
import { settingsText } from '../settings-text'
import { generalText, type GeneralText } from './general-text'
import { piSourceLabel, updatePercent, updateStatusDetail } from './general-model'
import {
  Button,
  SettingsAlert,
  SettingsCard,
  SettingsInlineAlert,
  SettingsLine,
  SettingsProgress,
  SettingsSwitch,
  SettingsValue
} from '../coss/kit'
import { FrictionSetting } from '../../friction/FrictionSetting'
import { TelemetrySetting } from '../../feedback/TelemetrySetting'
import { openFeedback } from '../../feedback/feedback-store'
import { feedbackText } from '../../feedback/feedback-text'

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
  const feedback = feedbackText(lang)
  const piInfo = useStore((s) => s.piInfo)
  const redetectPi = useStore((s) => s.redetectPi)
  const openBrowser = useStore((s) => s.openBrowser)
  const [status, setStatus] = useState<AppUpdateStatus | null>(null)
  const [detecting, setDetecting] = useState(false)
  const [confirmVersion, setConfirmVersion] = useState<string | undefined>(undefined)
  const [error, setError] = useState('')
  const [installRequested, setInstallRequested] = useState(false)
  const [checkRequested, setCheckRequested] = useState(false)
  const [logsDir, setLogsDir] = useState('')
  const installStage = status?.installing ?? (installRequested ? 'backup' : undefined)
  // check() 要等联网查完才返回，不能靠它或轮询来显示“检查中”
  const checking = checkRequested || status?.phase === 'checking'
  const downloading = status?.phase === 'downloading'
  const fastPoll = checking || downloading || installStage !== undefined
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

  const getPortable = (): void => {
    setError('')
    void manualUpdateStatus(status?.latest, status?.downloadUrl)
      .then(async (value) => {
        if (alive.current && value.downloadUrl) await window.yan.browser.openExternal(value.downloadUrl)
      })
      .catch((cause) => {
        if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
      })
  }

  const act = (action: 'check' | 'download' | 'later'): void => {
    setError('')
    const version = status?.latest
    let pending: Promise<AppUpdateStatus>
    if (action === 'check') {
      setCheckRequested(true)
      pending = window.yan.appUpdate.check()
    } else if (!status || !version) return
    else if (action === 'later') pending = window.yan.appUpdate.installLater(version, status.automatic)
    else pending = window.yan.appUpdate.download(version)
    void pending
      .then((value) => {
        if (!alive.current) return
        setStatus(value)
        if (action !== 'check' && (value.latest !== version || (action === 'later' && !value.scheduled))) setError(updateChangedText())
      })
      .catch((cause) => {
        if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (action === 'check' && alive.current) setCheckRequested(false)
      })
  }

  const install = (): void => {
    setConfirmVersion(undefined)
    if (installStage || !confirmVersion) return
    setError('')
    setInstallRequested(true)
    void window.yan.appUpdate
      .install(confirmVersion)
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

  const phase = checking
    ? text.aboutPhaseChecking
    : !status
      ? text.aboutPhaseIdle
      : status.phase === 'error' && status.failedStage === 'download'
        ? text.aboutPhaseDownloadError
        : status.phase === 'error' && status.failedStage === 'install'
          ? text.aboutPhaseInstallError
          : status.phase === 'downloaded' && status.scheduled
            ? status.scheduledOnQuit ? text.aboutPhaseScheduledQuit : text.aboutPhaseScheduled
            : text[PHASE_TEXT[status.phase]]
  const hasStatusError = !installStage && !checking && (status?.phase === 'error' || (status?.phase === 'downloaded' && !!status.error))
  // 签名问题重下一遍也一样，只给发布页
  const retryableDownload = status?.phase === 'error' && status.failedStage === 'download' && !!status.latest && !status.signature
  const showReleases = status?.phase === 'manual' || status?.phase === 'error'
  const rawError = hasStatusError && status?.errorDetail && status.errorDetail !== status.error ? status.errorDetail : ''
  const detail = checking ? '' : updateStatusDetail(status)
  const percent = updatePercent(status)
  const installText = installStage === 'restart' ? t('settings.about.installRestart') : t('settings.about.installBackup')
  const installStep = installStage === 'restart' ? 2 : 1

  return (
    <section className="flex min-w-0 flex-col gap-6" data-testid="v3-about-settings">
      {error ? <SettingsAlert>{error}</SettingsAlert> : null}

      <SettingsCard title={settingsCopy.groupAboutApp}>
        <SettingsLine
          settingId="about-version"
          label={text.aboutVersion}
          description={`${text.aboutBuild} ${formatBuildTime(BUILD_INFO.buildTime) || '—'}${
            BUILD_INFO.buildHash ? ` · ${BUILD_INFO.buildHash}` : ''
          }`}
          control={<SettingsValue testId="v3-about-version">{displayVersion(BUILD_INFO.version) || '—'}</SettingsValue>}
        />

        <SettingsLine
          settingId="about-update-check"
          label={text.aboutUpdates}
          description={
            <>
              <span data-testid="v3-about-update-state" className={hasStatusError ? 'text-destructive-foreground' : undefined}>
                {installStage
                  ? `${installText} · ${t('settings.about.installStep', { n: installStep })}`
                  : detail
                    ? `${phase} · ${detail}`
                    : phase}
              </span>
              {rawError ? (
                <details className="mt-1 text-muted-foreground" data-testid="v3-about-update-raw">
                  <summary className="cursor-pointer select-none">{text.aboutUpdateErrorDetail}</summary>
                  <code className="block select-text break-all font-mono text-xs">{rawError}</code>
                </details>
              ) : null}
              {installStage ? (
                <SettingsProgress label={installText} value={null} testId="v3-about-update-install-progress" stage={installStage} />
              ) : percent !== null ? (
                <SettingsProgress label={text.aboutPhaseDownloading} value={percent} testId="v3-about-update-progress" />
              ) : null}
            </>
          }
          control={
            <>
              {status?.phase === 'manual' && status.portable && status.downloadUrl ? (
                <Button size="sm" data-testid="v3-about-update-get" onClick={getPortable}>
                  {text.aboutUpdateGetPortable}
                </Button>
              ) : null}
              {showReleases ? (
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="v3-about-update-releases"
                  onClick={() => {
                    if (status.releaseUrl) void openBrowser(status.releaseUrl)
                  }}
                >
                  {text.aboutUpdateReleases}
                </Button>
              ) : null}
              {status?.phase === 'available' || retryableDownload ? (
                <Button variant="outline" size="sm" onClick={() => act('download')}>
                  {retryableDownload ? text.aboutUpdateRetryDownload : text.aboutUpdateDownload}
                </Button>
              ) : null}
              {status?.phase === 'downloaded' && !installStage && !status.scheduled && !status.installStalled ? (
                <Button variant="outline" size="sm" data-testid="v3-about-update-later" onClick={() => act('later')}>
                  {status.automatic ? text.aboutUpdateLater : text.aboutUpdateOnQuit}
                </Button>
              ) : null}
              {status?.phase === 'downloaded' || installStage ? (
                <Button size="sm" disabled={installStage !== undefined} data-testid="v3-about-update-install" onClick={() => setConfirmVersion(status?.latest)}>
                  {installStage ? t('settings.about.installing') : text.aboutUpdateInstall}
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                disabled={!status || installStage !== undefined || checking || status.phase === 'downloading'}
                data-testid="v3-about-update-check"
                onClick={() => act('check')}
              >
                {text.aboutUpdateCheck}
              </Button>
            </>
          }
        />

        <SettingsLine
          settingId="about-update-auto"
          label={text.aboutUpdateAuto}
          description={status?.portable ? text.aboutUpdateAutoPortableDesc : text.aboutUpdateAutoDesc}
          control={
            <SettingsSwitch
              label={text.aboutUpdateAuto}
              checked={status?.portable ? false : (status?.automatic ?? true)}
              disabled={!status || status.portable === true}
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
              testId="v3-about-update-auto"
            />
          }
        />
      </SettingsCard>

      <SettingsCard title={settingsCopy.groupAboutMore}>
        <SettingsLine
          settingId="about-pi-redetect"
          label={text.aboutPi}
          description={
            piInfo?.error ? (
              <SettingsInlineAlert>{piInfo.error}</SettingsInlineAlert>
            ) : (
              <>
                {text.aboutPiDesc} {piSourceLabel(piInfo?.source)} · {piInfo?.version ?? '—'}
              </>
            )
          }
          control={
            <Button variant="outline" size="sm" disabled={detecting} data-testid="v3-about-pi-redetect" onClick={() => void redetect()}>
              {detecting ? text.aboutRedetecting : text.aboutRedetect}
            </Button>
          }
        />

        <SettingsLine
          settingId="about-repository"
          label={text.aboutOpenSource}
          description={
            BUILD_INFO.repositoryUrl ? (
              <a
                href={BUILD_INFO.repositoryUrl}
                className="inline-flex items-center gap-1 font-mono text-foreground underline-offset-2 hover:underline"
                title={text.aboutOpen}
                data-testid="v3-about-repo"
                onClick={(event) => {
                  event.preventDefault()
                  void openBrowser(BUILD_INFO.repositoryUrl)
                }}
              >
                {BUILD_INFO.repositoryUrl.replace(/^https?:\/\//, '')}
                <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
              </a>
            ) : (
              '—'
            )
          }
        />

        <SettingsLine
          settingId="about-feedback"
          label={feedback.title}
          description={feedback.aboutDesc}
          control={
            <Button variant="outline" size="sm" data-testid="v3-about-feedback" onClick={openFeedback}>
              {feedback.aboutAction}
            </Button>
          }
        />

        <SettingsLine
          settingId="about-logs"
          label={text.aboutLogs}
          description={text.aboutLogsDesc}
          control={
            <Button variant="outline" size="sm" title={logsDir || undefined} data-testid="v3-about-logs-open" onClick={openLogs}>
              {text.aboutLogsOpen}
            </Button>
          }
        />

        {onShowOnboarding ? (
          <SettingsLine
            settingId="about-onboarding"
            label={settingsCopy.onboardingTitle}
            description={settingsCopy.onboardingDesc}
            control={
              <Button variant="outline" size="sm" data-testid="v3-about-onboarding" onClick={onShowOnboarding}>
                {settingsCopy.onboardingAction}
              </Button>
            }
          />
        ) : null}
        <FrictionSetting />
        <TelemetrySetting />
      </SettingsCard>

      <SettingsConfirm
        isOpen={!!confirmVersion}
        onOpenChange={(open) => { if (!open) setConfirmVersion(undefined) }}
        title={`${text.aboutUpdateInstall} ${confirmVersion ?? ''}`}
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

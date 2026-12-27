import { useState, type ReactElement } from 'react'
import { useT } from '../i18n'
import { useStore } from '../state/store'
import { Button, IconButton, Notice } from '../ui'
import { Copy, MessageSquareText, ScrollText } from '../ui/icons'
import { piExtensionSkipDetail, piExtensionSkipSummary } from '../../../shared/pi-extension-skip'
import { pick } from '../../../shared/ui-lang'
import { BUILD_INFO } from '../../../shared/build-info'
import { displayVersion } from '../../../shared/app-version'
import { openFeedback } from '../features/feedback/feedback-store'
import { useAppUpdateStatus } from '../features/update/update-watch'
import { connCause, connCauseText, connDiagnostics } from './conn-diagnosis'

const dismissedSkips = new Set<string>()

function openLogs(): void {
  void window.yan.logsDir().then((dir) => window.yan.openPath(dir)).catch(() => undefined)
}

function ExtensionSkipBanner(): ReactElement | null {
  const runnerId = useStore((s) => s.activeRunnerId)
  const skip = useStore((s) => s.runners.find((runner) => runner.id === s.activeRunnerId)?.extensionSkip)
  const [expanded, setExpanded] = useState(false)
  const [, setDismissals] = useState(0)
  if (!skip || !runnerId) return null
  const key = `${runnerId}\n${skip.mode}\n${skip.extensions.map((item) => item.path).join('\n')}`
  if (dismissedSkips.has(key)) return null
  const title = skip.extensions.length === 1
    ? pick(`插件「${skip.extensions[0].name}」坏了，这次先关掉了`, `The plugin "${skip.extensions[0].name}" broke and is off for now`)
    : pick('有插件坏了，这次先关掉了', 'A plugin broke and is off for now')
  return (
    <Notice
      tone="stall"
      compact
      className="v3-extension-skip"
      title={title}
      data-testid="v3-extension-skip"
      action={
        <div className="v3-extension-skip-actions">
          <Button size="sm" variant="secondary" data-testid="v3-extension-skip-manage" onPress={() => useStore.getState().openSettings('skills')}>
            {pick('去插件管理', 'Manage plugins')}
          </Button>
          <Button size="sm" variant="ghost" aria-expanded={expanded} onPress={() => setExpanded((open) => !open)}>
            {expanded ? pick('收起', 'Hide details') : pick('详情', 'Details')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              dismissedSkips.add(key)
              setDismissals((count) => count + 1)
            }}
          >
            {pick('关闭', 'Dismiss')}
          </Button>
        </div>
      }
    >
      {expanded ? <div className="v3-extension-skip-detail">{`${piExtensionSkipSummary(skip)}\n${piExtensionSkipDetail(skip)}`}</div> : null}
    </Notice>
  )
}

function StartupUpdateBanner(): ReactElement | null {
  const t = useT()
  const status = useAppUpdateStatus((s) => s.status)
  if (!status?.startupInstall || !status.installing) return null
  return (
    <Notice tone="info" compact loading className="v3-conn-banner" title={t('update.startupTitle', { v: displayVersion(status.startupInstall) })} data-testid="v3-startup-update">
      {status.installing === 'backup' ? t('update.startupBackup') : null}
    </Notice>
  )
}

function HelpActions({ detail }: { detail: string }): ReactElement {
  const conn = useStore((s) => s.conn)
  const copy = (): void => {
    const text = connDiagnostics({ version: displayVersion(BUILD_INFO.version), build: BUILD_INFO.buildHash, conn, detail, logs: useStore.getState().logs })
    void navigator.clipboard.writeText(text)
      .then(() => useStore.getState().notify('info', pick('诊断信息已复制', 'Diagnostics copied')))
      .catch(() => useStore.getState().notify('error', pick('复制失败', 'Copy failed')))
  }
  return (
    <>
      <IconButton size="sm" aria-label={pick('查看日志', 'Open logs')} data-testid="v3-conn-logs" onPress={openLogs}><ScrollText size={14} /></IconButton>
      <IconButton size="sm" aria-label={pick('复制诊断信息', 'Copy diagnostics')} data-testid="v3-conn-copy" onPress={copy}><Copy size={14} /></IconButton>
      <IconButton size="sm" aria-label={pick('反馈问题', 'Report a problem')} data-testid="v3-conn-feedback" onPress={openFeedback}><MessageSquareText size={14} /></IconButton>
    </>
  )
}

export function ConnBanner(): ReactElement | null {
  const t = useT()
  const conn = useStore((s) => s.conn)
  const connDetail = useStore((s) => s.connDetail)
  const bootstrapError = useStore((s) => s.bootstrapError)
  const bootstrap = useStore((s) => s.bootstrap)
  const refreshSessions = useStore((s) => s.refreshSessions)
  const [retrying, setRetrying] = useState(false)
  // 重试过一次还没好，才给日志、诊断和反馈：多数情况第一次重试就能恢复
  const [failedRetries, setFailedRetries] = useState(0)
  const [showDetail, setShowDetail] = useState(false)
  const down = !!bootstrapError || conn === 'exited' || conn === 'error'
  if (!down) {
    return (
      <>
        <StartupUpdateBanner />
        <ExtensionSkipBanner />
      </>
    )
  }
  const detail = bootstrapError ?? connDetail
  const cause = connCause(detail)
  const retry = (): void => {
    setRetrying(true)
    const work = bootstrapError ? bootstrap() : window.yan.start().then(() => refreshSessions())
    void work
      .catch(() => undefined)
      .finally(() => {
        setRetrying(false)
        const s = useStore.getState()
        if (s.bootstrapError || s.conn === 'exited' || s.conn === 'error') setFailedRetries((count) => count + 1)
      })
  }
  return (
    <Notice
      tone="fail"
      compact
      className="v3-conn-banner"
      title={bootstrapError ? pick('砚没能载入数据', 'Inkstone could not load its data') : t('conn.engineDown')}
      data-testid={bootstrapError ? 'v3-bootstrap-banner' : 'v3-conn-banner'}
      data-cause={cause}
      action={
        <div className="v3-extension-skip-actions">
          {failedRetries > 0 ? <HelpActions detail={detail} /> : null}
          {cause === 'git' ? (
            <Button size="sm" variant="secondary" data-testid="v3-conn-git" onPress={() => useStore.getState().openSettings('git')}>
              {pick('安装 Git', 'Install Git')}
            </Button>
          ) : null}
          <Button size="sm" variant={cause === 'git' ? 'ghost' : 'secondary'} isDisabled={retrying} data-testid="v3-conn-retry" onPress={retry}>
            {t('conn.retry')}
          </Button>
        </div>
      }
    >
      {connCauseText(cause)}
      {detail ? (
        <>
          {' '}
          <button type="button" className="v3-conn-detail-toggle" aria-expanded={showDetail} onClick={() => setShowDetail((open) => !open)}>
            {showDetail ? pick('收起', 'Hide') : pick('详情', 'Details')}
          </button>
          {showDetail ? <div className="v3-extension-skip-detail">{detail}</div> : null}
        </>
      ) : null}
    </Notice>
  )
}

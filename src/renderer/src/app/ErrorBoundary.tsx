import { Component, lazy, Suspense, type ErrorInfo, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { Button, IconButton } from '../ui'
import { Copy, MessageSquareText, RefreshCw, ScrollText } from '../ui/icons'
import { isStaleChunkError } from '../lib/preload-recovery'
import { reportRendererError } from '../features/feedback/install'
import { openFeedback, useFeedback } from '../features/feedback/feedback-store'
import { BUILD_INFO } from '../../../shared/build-info'
import { displayVersion } from '../../../shared/app-version'
import { pick } from '../../../shared/ui-lang'

const FeedbackDialog = lazy(() => import('../features/feedback/FeedbackDialog').then((m) => ({ default: m.FeedbackDialog })))

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
  stack?: string
}

function errorReport(error: Error, stack?: string): string {
  return [`Inkstone ${displayVersion(BUILD_INFO.version)}${BUILD_INFO.buildHash ? ` (${BUILD_INFO.buildHash})` : ''}`, `${error.name}: ${error.message}`, error.stack ?? '', stack ? `Component stack:${stack}` : ''].filter(Boolean).join('\n')
}

function copyError(error: Error, stack?: string): void {
  void navigator.clipboard.writeText(errorReport(error, stack)).catch(() => undefined)
}

function openLogs(): void {
  void window.yan.logsDir().then((dir) => window.yan.openPath(dir)).catch(() => undefined)
}

export class V3ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[v3-shell] 渲染异常', error, info.componentStack)
    reportRendererError(error)
    this.setState({ stack: info.componentStack ?? undefined })
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return <V3Fatal error={this.state.error} stack={this.state.stack} />
  }
}

function V3Fatal({ error, stack }: { error: Error; stack?: string }): ReactNode {
  const { lang } = useI18n()
  const zh = lang !== 'en-US'
  const feedbackOpen = useFeedback((s) => s.open)
  // 构建产物更新后旧窗口的懒加载会失败：这不是缺陷，说明清楚并让用户重载即可。
  const stale = isStaleChunkError(error.message)
  return (
    <div className="v3-fatal" role="alert" data-testid="v3-fatal">
      <h1>{stale ? (zh ? '应用已经更新' : 'The app was updated') : zh ? '界面出错了' : 'The interface ran into a problem'}</h1>
      <p>
        {stale
          ? zh
            ? '这个窗口还停留在旧版本，重新载入就会回到新版本。会话数据没有丢失。'
            : 'This window is still on the previous build. Reload to switch to the new version. Your sessions are safe.'
          : pick('会话数据没有丢失。重新载入可以回到界面；反复出现请把错误信息反馈给我们。', 'Your session data is safe. Reload to get back; if it keeps happening, send us the error.')}
      </p>
      <pre className="v3-fatal-detail">{error.message}</pre>
      <div className="v3-fatal-actions">
        <Button variant="primary" onPress={() => window.location.reload()}>
          {zh ? '重新载入' : 'Reload'}
        </Button>
        {stale ? null : (
          <>
            <Button variant="secondary" icon={<Copy size={14} />} data-testid="v3-fatal-copy" onPress={() => copyError(error, stack)}>
              {pick('复制错误信息', 'Copy error')}
            </Button>
            <Button variant="secondary" icon={<ScrollText size={14} />} data-testid="v3-fatal-logs" onPress={openLogs}>
              {pick('打开日志', 'Open logs')}
            </Button>
            <Button variant="secondary" icon={<MessageSquareText size={14} />} data-testid="v3-fatal-feedback" onPress={openFeedback}>
              {pick('反馈', 'Feedback')}
            </Button>
          </>
        )}
      </div>
      {feedbackOpen ? (
        <Suspense fallback={null}>
          <FeedbackDialog />
        </Suspense>
      ) : null}
    </div>
  )
}

interface PanelProps {
  children: ReactNode
  name: string
}

// 一个面板出错只换掉它自己，别让整个窗口变成错误页
export class PanelErrorBoundary extends Component<PanelProps, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[v3-panel:${this.props.name}] 渲染异常`, error, info.componentStack)
    reportRendererError(error)
    this.setState({ stack: info.componentStack ?? undefined })
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return <PanelFatal error={this.state.error} stack={this.state.stack} name={this.props.name} onRetry={() => this.setState({ error: null, stack: undefined })} />
  }
}

function PanelFatal({ error, stack, name, onRetry }: { error: Error; stack?: string; name: string; onRetry: () => void }): ReactNode {
  return (
    <div className="v3-panel-fatal" role="alert" data-testid={`v3-panel-fatal-${name}`}>
      <span className="v3-panel-fatal-title">{pick('这块出错了', 'This panel ran into a problem')}</span>
      <code className="v3-panel-fatal-detail" title={error.message}>{error.message}</code>
      <span className="v3-panel-fatal-actions">
        <IconButton size="sm" aria-label={pick('重试', 'Retry')} onPress={onRetry}><RefreshCw size={14} /></IconButton>
        <IconButton size="sm" aria-label={pick('复制错误信息', 'Copy error')} onPress={() => copyError(error, stack)}><Copy size={14} /></IconButton>
        <IconButton size="sm" aria-label={pick('反馈', 'Feedback')} onPress={openFeedback}><MessageSquareText size={14} /></IconButton>
      </span>
    </div>
  )
}

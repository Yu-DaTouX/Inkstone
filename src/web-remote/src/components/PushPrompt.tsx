import { useEffect, useState, type ReactElement } from 'react'
import { pick } from '@shared/ui-lang'
import type { RemoteClient } from '../api/client'
import { enableWebPush, getPushSupportState, type PushSupportState } from '../api/push'
import { BellIcon } from './Icons'

// 配对成功后问一次要不要锁屏提醒；开不了的环境只说下一步，不给按钮
function nextStep(state: PushSupportState): string {
  if (state === 'needs-https') return pick('现在是 HTTP 连接，浏览器不给锁屏提醒。需要的话在电脑「手机与远程 → 高级」设好 HTTPS 入口，再重新配对。', 'This is an HTTP connection, so the browser can’t alert you. Set an HTTPS address in Phone & remote → Advanced on the computer, then pair again.')
  if (state === 'needs-ios-homescreen') return pick('先点 Safari「分享 → 添加到主屏幕」，从主屏幕图标打开、重新扫码配对后再开启。', 'Tap Share → Add to Home Screen in Safari, open it from that icon, pair again, then turn alerts on.')
  if (state === 'native-app') return pick('App 里还没有锁屏提醒；需要的话用手机浏览器打开网页版。', 'The app has no lock-screen alerts yet; use the web version in your phone browser.')
  if (state === 'denied') return pick('通知被浏览器拒绝了：在浏览器设置里允许通知后，再到侧栏「设置」里开启。', 'Notifications are blocked: allow them in the browser settings, then turn alerts on under Settings.')
  return ''
}

export function PushPrompt({ client, onDone }: { client: RemoteClient; onDone: () => void }): ReactElement | null {
  const [state, setState] = useState<PushSupportState | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    let alive = true
    void getPushSupportState(client).then(
      (next) => {
        if (!alive) return
        if (next === 'subscribed' || next === 'desktop' || next === 'unsupported') onDone()
        else setState(next)
      },
      () => {
        if (alive) onDone()
      }
    )
    return () => {
      alive = false
    }
  }, [client, onDone])

  if (!state) return null

  const enable = async (): Promise<void> => {
    setBusy(true)
    try {
      const res = await enableWebPush(client)
      if (res.ok) onDone()
      else setMessage(res.error || pick('没能开启', 'Could not turn it on'))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const hint = message || nextStep(state)
  return (
    <div className="rw-push-prompt" role="dialog" aria-label={pick('锁屏提醒', 'Lock-screen alerts')} data-testid="remote-push-prompt" data-state={state}>
      <div className="rw-push-prompt-head">
        <BellIcon size={15} />
        {pick('想在锁屏收到审批？', 'Get approvals on the lock screen?')}
      </div>
      {hint ? <div className="v3w-muted">{hint}</div> : null}
      <div className="rw-push-prompt-actions">
        {state === 'ready' ? (
          <button type="button" className="v3w-btn sm primary" disabled={busy} onClick={() => void enable()} data-testid="remote-push-prompt-enable">
            {pick('开启提醒', 'Turn on alerts')}
          </button>
        ) : null}
        <button type="button" className="v3w-btn sm" onClick={onDone} data-testid="remote-push-prompt-later">
          {state === 'ready' ? pick('以后再说', 'Not now') : pick('知道了', 'Got it')}
        </button>
      </div>
    </div>
  )
}

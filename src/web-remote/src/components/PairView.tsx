import { useState, type ReactElement } from 'react'
import { defaultBrowserDeviceName, pairViaPayload, type Connection } from '../api/client'
import { parsePairingPayload, type RelayPairing } from '../api/tunnel'
import { BrandIcon } from './Icons'
import { isNativeApp } from '../api/native'
import { isDesktopController } from '../api/desktop'
import { channelLabel } from '../api/channel-label'
import { pick } from '@shared/ui-lang'

interface PairViewProps {
  initialPairing: RelayPairing | null
  hasExisting: boolean
  onCancel?: () => void
  onPaired: (conn: Connection) => void
}

export function PairView({ initialPairing, hasExisting, onCancel, onPaired }: PairViewProps): ReactElement {
  const [linkText, setLinkText] = useState('')
  const [deviceName, setDeviceName] = useState(() => defaultBrowserDeviceName())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<RelayPairing | null>(initialPairing)

  const connectPayload = async (payload: RelayPairing): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const conn = await pairViaPayload(payload, deviceName.trim() || defaultBrowserDeviceName())
      onPaired(conn)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const onSubmitLink = (): void => {
    const parsed = parsePairingPayload(linkText)
    if (!parsed) {
      setError(pick('配对链接不完整：请在电脑上「设置 → 手机与远程」重新复制，或直接扫码打开', 'Incomplete pairing link: copy it again from Settings → Phone & remote on the computer, or scan the code'))
      return
    }
    setPending(parsed)
    void connectPayload(parsed)
  }

  // 砚主窗口里的面板：配对在主程序的设置页里做，这里只说去哪
  if (isDesktopController()) {
    return (
      <div className="rw-pair-page" data-testid="remote-pair-page">
        <div className="rw-pair-box">
          <div className="v3w-side-brand">
            <BrandIcon size={17} />
            <span style={{ fontSize: 15 }}>Inkstone</span>
          </div>
          <div className="v3w-muted">{pick('这台电脑已不在配对列表里。请在砚的「设置 → 手机与远程 → 我去连别的电脑」里粘贴对方的配对链接，再从那里打开。', 'This computer is no longer paired. Paste its pairing link in Settings → Phone & remote → Connect to another computer, then open it from there.')}</div>
        </div>
      </div>
    )
  }

  return (
    <div className="rw-pair-page" data-testid="remote-pair-page">
      <div className="rw-pair-box">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div className="v3w-side-brand">
            <BrandIcon size={17} />
            <span style={{ fontSize: 15 }}>Inkstone</span>
          </div>
          {hasExisting && onCancel ? (
            <button type="button" className="v3w-btn sm" onClick={onCancel}>返回</button>
          ) : null}
        </div>

        <div className="v3w-muted">在 iOS / Android 手机或浏览器中端到端加密连接电脑端 Inkstone：查看进度、回复提问、批准操作并继续对话。</div>

        {pending ? (
          <div className="v3w-section" style={{ borderBottom: 'none', paddingBottom: 0 }}>
            <div className="v3w-section-head">确认连接到电脑</div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>{pending.computerName}</div>
            {pending.fingerprint ? (
              <div className="v3w-muted">主机指纹：<strong style={{ fontFamily: 'monospace', color: 'var(--fg)' }}>{pending.fingerprint}</strong></div>
            ) : null}
            <div className="v3w-muted">{channelLabel(Boolean(pending.direct?.length), Boolean(pending.join))}</div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="v3w-muted">这台设备的显示名称</span>
              <input className="v3w-input" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={60} />
            </label>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button type="button" className="v3w-btn primary" style={{ flex: 1 }} disabled={busy} onClick={() => void connectPayload(pending)} data-testid="remote-pair-confirm">
                {busy ? '正在建立加密连接…' : '确认并配对'}
              </button>
              <button type="button" className="v3w-btn" disabled={busy} onClick={() => setPending(null)}>取消</button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="v3w-muted">粘贴电脑端生成的配对链接（也可直接用手机相机扫电脑端二维码打开）</span>
              <textarea
                className="v3w-input"
                style={{ height: 84, padding: '8px 10px', resize: 'none' }}
                placeholder="https://.../r/#p=... 或 http://100.x.x.x:37892/#p=..."
                value={linkText}
                onChange={(e) => setLinkText(e.target.value)}
                data-testid="remote-pair-input"
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="v3w-muted">设备名称</span>
              <input className="v3w-input" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={60} />
            </label>
            <button type="button" className="v3w-btn primary" disabled={busy || !linkText.trim()} onClick={onSubmitLink} data-testid="remote-pair-submit">
              {busy ? '正在配对…' : '配对连接'}
            </button>
          </div>
        )}

        {error ? <div className="v3w-msg-error" data-testid="remote-pair-error">{error}</div> : null}

        {isNativeApp() ? null : (
          <div className="v3w-muted" style={{ borderTop: '1px solid var(--line)', paddingTop: 10, lineHeight: 1.6 }}>
            提示：在 iOS Safari 打开 HTTPS 入口后，点击「分享 → 添加到主屏幕」即可作为独立 App 使用并开启锁屏审批推送。
          </div>
        )}
      </div>
    </div>
  )
}

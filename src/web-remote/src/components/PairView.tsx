import { useState, type ReactElement } from 'react'
import { defaultBrowserDeviceName, pairViaPayload, type Connection } from '../api/client'
import { parsePairingPayload, type RelayPairing } from '../api/tunnel'
import { BrandIcon } from './Icons'
import { Camera } from '@icons'
import { isNativeApp, pairScanner, scanPairingCode } from '../api/native'
import { isDesktopController } from '../api/desktop'
import { isStandalonePwa } from '../api/push'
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
  const scanner = pairScanner()
  const [scanning, setScanning] = useState(false)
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

  const reviewLink = (link: string, scanned = false): void => {
    const parsed = parsePairingPayload(link)
    if (!parsed) {
      setError(scanned
        ? pick('这不是有效的砚配对码。请扫描电脑端「设置 → 手机与远程」里生成的二维码。', 'Invalid pairing code. Scan the code in Settings → Phone & remote on the computer.')
        : pick('配对链接不完整，请在电脑端「设置 → 手机与远程」重新复制。', 'Incomplete pairing link. Copy it again from Settings → Phone & remote on the computer.'))
      return
    }
    // 粘贴和扫码一样先停在确认页：主机指纹要人和电脑屏幕对过才连
    setError('')
    setLinkText('')
    setPending(parsed)
  }

  const scan = async (): Promise<void> => {
    if (!scanner || scanning || busy) return
    setScanning(true)
    setError('')
    const result = await scanPairingCode(scanner)
    setScanning(false)
    if (result.kind === 'scanned') reviewLink(result.text, true)
    if (result.kind === 'denied') {
      setError(pick('未获得相机权限。请在系统设置里允许砚使用相机，或粘贴配对链接。', 'Allow camera access for Inkstone in system settings, or paste the pairing link.'))
    }
    if (result.kind === 'unavailable') {
      setError(pick('无法打开相机，请重试或粘贴配对链接。', 'Camera unavailable. Try again or paste the pairing link.'))
    }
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
            <button type="button" className="v3w-btn sm" disabled={busy || scanning} onClick={onCancel}>返回</button>
          ) : null}
        </div>

        {scanner ? !pending && (
          <div className="v3w-muted">{pick('在电脑端打开「设置 → 手机与远程」，点击「生成配对码」。', 'On the computer, open Settings → Phone & remote and select Generate pairing code.')}</div>
        ) : <div className="v3w-muted">在 iOS / Android 手机或浏览器中端到端加密连接电脑端 Inkstone：查看进度、回复提问、批准操作并继续对话。</div>}

        {pending ? (
          <div className="v3w-section" style={{ borderBottom: 'none', paddingBottom: 0 }}>
            <div className="v3w-section-head">{pick('确认连接到电脑', 'Confirm the computer')}</div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>{pending.computerName}</div>
            {pending.fingerprint ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} data-testid="remote-pair-fingerprint">
                <span className="v3w-muted">{pick('和电脑上「主机指纹」一致吗？', 'Does it match the host fingerprint on the computer?')}</span>
                <div className="rw-fingerprint">
                  {pending.fingerprint.split('-').map((group, index) => <span key={index}>{group}</span>)}
                </div>
              </div>
            ) : (
              <div className="v3w-msg-error" data-testid="remote-pair-no-fingerprint">{pick('这个链接没带主机指纹，没法核对；只在确定是自己电脑给的链接时继续。', 'This link has no host fingerprint to check. Continue only if you are sure it came from your computer.')}</div>
            )}
            <div className="v3w-muted">{channelLabel(Boolean(pending.direct?.length), Boolean(pending.join))}</div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="v3w-muted">这台设备的显示名称</span>
              <input className="v3w-input" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={60} />
            </label>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button type="button" className="v3w-btn primary" style={{ flex: 1 }} disabled={busy} onClick={() => void connectPayload(pending)} data-testid="remote-pair-confirm">
                {busy ? pick('正在建立加密连接…', 'Connecting securely…') : pending.fingerprint ? pick('一致，配对', 'It matches, pair') : pick('确认并配对', 'Confirm and pair')}
              </button>
              <button type="button" className="v3w-btn" disabled={busy} onClick={() => setPending(null)}>{pick('不一致', 'No match')}</button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {scanner && <>
              <button type="button" className="v3w-btn primary rw-pair-scan" data-testid="remote-pair-scan"
                disabled={busy || scanning} onClick={() => void scan()}>
                <Camera size={18} />{scanning ? pick('正在扫码…', 'Scanning…') : pick('扫一扫', 'Scan QR code')}
              </button>
              <div className="rw-pair-or v3w-muted">{pick('或', 'or')}</div>
            </>}
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="v3w-muted">{isNativeApp() ? pick('粘贴电脑端生成的配对链接', 'Paste the pairing link from the computer') : '粘贴电脑端生成的配对链接（也可直接用手机相机扫电脑端二维码打开）'}</span>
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
            <button type="button" className={scanner ? 'v3w-btn' : 'v3w-btn primary'} disabled={busy || scanning || !linkText.trim()} onClick={() => reviewLink(linkText)} data-testid="remote-pair-submit">
              {busy ? '正在配对…' : '配对连接'}
            </button>
          </div>
        )}

        {error ? <div role="alert" className="v3w-msg-error" data-testid="remote-pair-error">{error}</div> : null}

        <div className="v3w-muted" style={{ borderTop: '1px solid var(--line)', paddingTop: 10, lineHeight: 1.6 }} data-testid="remote-pair-tip">
          {isNativeApp()
            ? pick('配对后，任务仍在电脑上运行。请勿分享配对码或链接。', 'Tasks run on your computer. Keep the pairing code and link private.')
            : isStandalonePwa() && !hasExisting
              ? pick('从主屏幕图标打开要重新配对：在电脑上点「生成配对码」，再从这里扫一次。', 'Opened from the Home Screen, so pair again: generate a code on the computer and scan it from here.')
              : pick('要锁屏提醒：iPhone 先在 Safari「分享 → 添加到主屏幕」，从主屏幕图标打开后再扫码配对。', 'For lock-screen alerts on iPhone: tap Share → Add to Home Screen in Safari first, then pair from that icon.')}
        </div>
      </div>
    </div>
  )
}

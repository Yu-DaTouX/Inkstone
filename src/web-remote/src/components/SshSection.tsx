import { useEffect, useState, type ReactElement } from 'react'
import type { RemoteComputerSsh } from '@shared/remote-control'
import type { RemoteClient } from '../api/client'
import { desktopBridge } from '../api/desktop'
import { pick } from '@shared/ui-lang'
import { SetSection } from './SettingRows'

// 只在砚主窗口的面板里出现：看被控端有没有给这台设备打开 SSH 完全控制、打开 SSH 终端。
// 交公钥、登记别名、中继上的隧道入口都由砚主进程做；开关只能在被控电脑上打开，这里什么都改不了
export function SshSection({ client }: { client: RemoteClient }): ReactElement | null {
  const bridge = desktopBridge()
  const id = client.connection.id
  const [ssh, setSsh] = useState<RemoteComputerSsh | null | undefined>(undefined)
  const [message, setMessage] = useState('')
  const [command, setCommand] = useState('')
  const [busy, setBusy] = useState(false)
  const [needClient, setNeedClient] = useState(false)
  const [needFeatures, setNeedFeatures] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!bridge) return
    let alive = true
    setSsh(undefined)
    setMessage('')
    setCommand('')
    setNeedClient(false)
    setNeedFeatures(false)
    void bridge.sshStatus(id).then(
      (view) => {
        if (!alive) return
        setSsh(view?.ssh ?? null)
        if (view && view.state !== 'online' && view.error) setMessage(view.error)
      },
      () => {
        if (alive) setSsh(null)
      }
    )
    return () => {
      alive = false
    }
  }, [bridge, id, tick])

  if (!bridge) return null

  const open = async (): Promise<void> => {
    setBusy(true)
    setMessage('')
    setCommand('')
    setNeedClient(false)
    try {
      const res = await bridge.openSsh(id)
      setMessage(res.ok ? '已在新窗口打开 SSH 终端，关掉窗口连接就断开；连不上时窗口会停住显示原因。' : res.error ?? '没能打开 SSH 终端')
      if (res.code === 'no-client') setNeedClient(true)
      else if (!res.ok && res.command) setCommand(res.command)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const installClient = async (): Promise<void> => {
    setBusy(true)
    setMessage('正在安装 OpenSSH 客户端，会弹出一次管理员确认，下载可能要几分钟…')
    try {
      const res = await bridge.installSshClient()
      if (res.ok) {
        setNeedClient(false)
        setBusy(false)
        await open()
        return
      }
      setMessage(
        res.reason === 'declined' ? pick('你在管理员确认里点了「否」，没有安装。', 'You chose No in the administrator prompt; nothing was installed.')
          : res.reason === 'not-elevated' ? pick('没拿到管理员权限：请换管理员账户，或在 Windows 设置 → 系统 → 可选功能 里添加「OpenSSH 客户端」。', 'No administrator rights: use an administrator account, or add OpenSSH Client in Windows Settings → System → Optional features.')
            : pick(`没装上：${res.error ?? '未知错误'}。可以在 Windows 设置 → 系统 → 可选功能 里添加「OpenSSH 客户端」。`, `Not installed: ${res.error ?? 'unknown error'}. You can add OpenSSH Client in Windows Settings → System → Optional features.`)
      )
      if (res.reason !== 'declined' && bridge?.openOptionalFeatures) setNeedFeatures(true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SetSection title="SSH 完全控制" testId="remote-ssh"><div className="rw-set-text">
      {ssh === undefined ? <div className="v3w-muted">正在查询…</div> : null}
      {ssh === null ? (
        <div className="v3w-muted">
          {pick('被控电脑没有给这台设备打开 SSH。需要时请在被控电脑的「设置 → 手机与远程 → 已配对设备」里打开，打开后点「重新查询」。', 'The other computer has not turned on SSH for this device. Turn it on there in Settings → Phone & remote → Paired devices, then check again.')}
          <div>
            <button type="button" className="v3w-btn sm" onClick={() => setTick((n) => n + 1)} data-testid="remote-ssh-refresh">重新查询</button>
          </div>
        </div>
      ) : null}
      {ssh ? (
        <>
          <div className="v3w-muted">
            以 {ssh.user} 的身份登录被控电脑的系统终端，不经过砚的审批。{ssh.pinned ? '' : '被控端没读到 SSH 主机公钥，第一次连接时会记住对方。'}
          </div>
          <button type="button" className="v3w-btn sm primary" disabled={busy} onClick={() => void open()} data-testid="remote-ssh-open">
            打开 SSH 终端
          </button>
        </>
      ) : null}
      {message ? <div className="v3w-muted">{message}</div> : null}
      {needClient ? (
        <button type="button" className="v3w-btn sm primary" disabled={busy} onClick={() => void installClient()} data-testid="remote-ssh-install-client">
          安装 SSH 客户端
        </button>
      ) : null}
      {needFeatures ? (
        <button type="button" className="v3w-btn sm" onClick={() => void bridge.openOptionalFeatures?.()} data-testid="remote-ssh-optional-features">
          {pick('打开可选功能', 'Open Optional features')}
        </button>
      ) : null}
      {command ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <code style={{ flex: 1, wordBreak: 'break-all', fontSize: 12 }} data-testid="remote-ssh-command">{command}</code>
          <button type="button" className="v3w-btn sm" onClick={() => void navigator.clipboard.writeText(command).catch(() => undefined)}>复制</button>
        </div>
      ) : null}
    </div></SetSection>
  )
}

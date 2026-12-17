import { useEffect, useState, type ReactElement } from 'react'
import type { RemoteSshInfo } from '@shared/remote-protocol'
import type { RemoteClient } from '../api/client'
import { desktopBridge } from '../api/desktop'

// 只在砚桌面端的控制窗口里出现：交 SSH 公钥、看被控端有没有给这台设备打开 SSH 完全控制、打开 SSH 终端。
// 开关只能在被控电脑上打开，这里什么都改不了
export function SshSection({ client }: { client: RemoteClient }): ReactElement | null {
  const bridge = desktopBridge()
  const [ssh, setSsh] = useState<RemoteSshInfo | null | undefined>(undefined)
  const [message, setMessage] = useState('')
  const [command, setCommand] = useState('')
  const [busy, setBusy] = useState(false)
  const [needClient, setNeedClient] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!bridge) return
    let alive = true
    setSsh(undefined)
    setMessage('')
    setCommand('')
    setNeedClient(false)
    void (async () => {
      try {
        await client.uploadSshKey(await bridge.sshPublicKey())
      } catch {
        // 被控端太旧或钥匙生成失败都不影响别的功能
      }
      try {
        const info = await client.info()
        if (alive) setSsh(info.ssh ?? null)
      } catch {
        if (alive) setSsh(null)
      }
    })()
    return () => {
      alive = false
    }
  }, [bridge, client, tick])

  if (!bridge) return null

  const open = async (): Promise<void> => {
    if (!ssh) return
    const host = client.directHost
    if (!host) {
      setMessage('SSH 需要经 Tailscale、Radmin 或局域网直连；现在是经中继连的，用不了。')
      return
    }
    setBusy(true)
    setMessage('')
    setCommand('')
    setNeedClient(false)
    try {
      // 打开前再问一次：被控端刚配好时主机公钥、端口可能才读到，开关也可能刚被关掉
      let target = ssh
      try {
        const fresh = (await client.info()).ssh ?? null
        setSsh(fresh)
        if (!fresh) return
        target = fresh
      } catch {
        // 查询失败就用已知的
      }
      const res = await bridge.openSsh({ host, user: target.user, port: target.port, hostKeys: target.hostKeys })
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
        res.reason === 'declined' ? '你在管理员确认里点了「否」，没有安装。'
          : res.reason === 'not-elevated' ? '没拿到管理员权限：这台电脑关了 UAC，当前账户又不是管理员。请换管理员账户，或在「设置 → 应用 → 可选功能」里添加「OpenSSH 客户端」。'
            : `没装上：${res.error ?? '未知错误'}。可以在「设置 → 应用 → 可选功能」里添加「OpenSSH 客户端」。`
      )
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="v3w-section" data-testid="remote-ssh">
      <div className="v3w-section-head">SSH 完全控制</div>
      {ssh === undefined ? <div className="v3w-muted">正在查询…</div> : null}
      {ssh === null ? (
        <div className="v3w-muted">
          被控电脑没有给这台设备打开 SSH。需要时请在被控电脑的「设置 → 远程连接 → 设备」里打开，打开后点「重新查询」。
          <div>
            <button type="button" className="v3w-btn sm" onClick={() => setTick((n) => n + 1)} data-testid="remote-ssh-refresh">重新查询</button>
          </div>
        </div>
      ) : null}
      {ssh ? (
        <>
          <div className="v3w-muted">
            以 {ssh.user} 的身份登录被控电脑的系统终端，不经过砚的审批。{ssh.hostKeys.length ? '' : '被控端没读到 SSH 主机公钥，第一次连接时会记住对方。'}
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
      {command ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <code style={{ flex: 1, wordBreak: 'break-all', fontSize: 12 }} data-testid="remote-ssh-command">{command}</code>
          <button type="button" className="v3w-btn sm" onClick={() => void navigator.clipboard.writeText(command).catch(() => undefined)}>复制</button>
        </div>
      ) : null}
    </div>
  )
}

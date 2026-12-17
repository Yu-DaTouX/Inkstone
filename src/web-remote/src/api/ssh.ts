import type { RemoteSshInfo } from '@shared/remote-protocol'
import type { RemoteDesktopSshStream, RemoteSshPrepareResult } from '@shared/remote-control'
import type { RemoteClient } from './client'
import { desktopBridge } from './desktop'

// 控制窗口连上一台电脑、对方给这台设备开了 SSH 时，在控制端登记一个固定别名，控制端的 agent 用 `ssh -F <配置> <别名>`。
// 直连的写对方地址；经中继的写本机隧道入口，ssh 连进入口的字节由这里送进加密隧道

const routes = new Map<string, RemoteClient>()
let listening = false

function listen(): void {
  const bridge = desktopBridge()
  if (listening || !bridge?.onSshStream) return
  listening = true
  bridge.onSshStream((stream: RemoteDesktopSshStream) => {
    const client = routes.get(stream.alias)
    if (!client) return stream.end()
    const remote = client.openSshStream({
      onOpen: () => undefined,
      onData: (bytes) => stream.send(bytes),
      onEnd: () => stream.end()
    })
    stream.listen((bytes) => remote.write(bytes), () => remote.end())
  })
}

/** 交公钥、问对方开没开 SSH；开了就登记。返回最新的 SSH 信息（null 为没开） */
export async function syncSsh(client: RemoteClient): Promise<{ ssh: RemoteSshInfo | null; prepared: RemoteSshPrepareResult | null }> {
  const bridge = desktopBridge()
  if (!bridge) return { ssh: null, prepared: null }
  try {
    await client.uploadSshKey(await bridge.sshPublicKey())
  } catch {
    // 被控端太旧或钥匙生成失败都不影响别的功能
  }
  const ssh = (await client.info()).ssh ?? null
  if (!ssh) return { ssh, prepared: null }
  return { ssh, prepared: await prepareSsh(client, ssh) }
}

export async function prepareSsh(client: RemoteClient, ssh: RemoteSshInfo): Promise<RemoteSshPrepareResult | null> {
  const bridge = desktopBridge()
  if (!bridge?.prepareSsh) return null
  const host = client.directHost ?? ''
  listen()
  const prepared = await bridge.prepareSsh({ host, user: ssh.user, port: ssh.port, hostKeys: ssh.hostKeys, ...client.sshIdentity })
  if (prepared.ok && prepared.alias) routes.set(prepared.alias, client)
  return prepared
}

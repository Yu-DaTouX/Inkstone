import type { RemoteComputers } from './remote-computers'
import { remoteControlSshDir, remoteSshAgentSummary } from './remote-control-ssh-targets'
import { pick } from '../shared/ui-lang'

let controller: RemoteComputers | undefined
export function setRemoteController(computers: RemoteComputers): void {
  controller = computers
}

export function remoteController(): RemoteComputers {
  if (!controller) throw new Error(pick('远程连接尚未就绪', 'Remote connections are not ready'))
  return controller
}

/** 设置里添加的 Linux 主机，给危险命令守卫认；名单读不出来时给 null，守卫会把每个 ssh 目标都当远端判断 */
export async function guardedSshHosts(): Promise<string[] | null> {
  if (!controller) return []
  try {
    return (await controller.list()).flatMap(view => view.linuxHost ? [view.linuxHost.toLowerCase()] : [])
  } catch {
    return null
  }
}

export const linuxSshOptions = ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes', 'ControlMaster=no', 'ControlPath=none', 'ConnectTimeout=15']

export async function remoteTargets(computers = remoteController()) {
  const views = await computers.list()
  return views.flatMap(view => {
    const alias = view.linuxHost ? `ssh:${view.linuxHost}` : view.ssh?.alias
    if (!alias || view.state === 'revoked') return []
    return [{ id: view.id, alias, computer: view.computerName, nickname: view.nickname, desktop: !!view.desktop,
      linuxHost: view.linuxHost, online: view.state === 'online', system: view.system, problem: view.linuxHost ? view.error : undefined }]
  })
}

export async function remoteTargetSummary() {
  const ssh = await remoteSshAgentSummary(remoteControlSshDir())
  const targets = (await remoteTargets()).map(({ id: _id, online, linuxHost, system, problem, ...target }) => {
    if (linuxHost) {
      const options = linuxSshOptions.map(option => `-o ${option}`).join(' ')
      return { ...target, via: 'openssh', ready: online || null, ...(system ? { system } : {}), ...(problem ? { problem } : {}), command: `ssh ${options} ${linuxHost} "<command>"` }
    }
    const saved = ssh.targets.find(entry => entry.alias === target.alias)
    return { ...saved, ...target, ready: online && saved?.ready === true }
  })
  return { config: ssh.config, targets }
}

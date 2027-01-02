import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { APPROVAL_DETAIL_MAX } from '../../shared/approval'
import { classifyMcpResult } from '../../shared/mcp'
import { pick } from '../../shared/ui-lang'
import type { DangerConfirmPrompt } from '../agent'
import { CapabilityCommandError, type CapabilityCommandResult } from '../capability-server'
import { computerForeground } from './computer-approval'
import { cuaTools } from '../mcp/cua-desktop'
import { saveResultImages, wrapExternalMcpText } from '../mcp/tool-service'
import { YAN_DIR } from '../paths'
import { remoteController, remoteTargets, remoteTargetSummary } from '../remote-targets'
import { REMOTE_SSH_CONFIG, remoteControlSshDir } from '../remote-control-ssh-targets'
import { planTransfer, sftpBatch, transferFile } from '../remote-transfer'
import { projectForSession } from '../remote-project'
import { projectOperation, runProjectSsh } from '../remote-project-ssh'
import { runRemoteBatch } from './remote-run'

export interface RemoteCommandHost {
  cwd(): string
  session(): { sessionId?: string }
  approvalOwner(): NonNullable<DangerConfirmPrompt['owner']>
  confirmDanger(request: DangerConfirmPrompt): Promise<{ decision: string } | null>
}

export async function runRemoteCommand(host: RemoteCommandHost, command: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<CapabilityCommandResult> {
  if (command === 'remote.run') return runRemoteBatch(host, params, signal)
  const session = host.session().sessionId
  const project = session && (command === 'remote.project' || command === 'remote.ssh') ? projectForSession(session) : null
  if (command === 'remote.ssh') {
    const data = { ...await remoteTargetSummary(), ...(project ? { project: { alias: project.alias, root: project.root } } : {}) }
    return { data, summary: data }
  }
  if (command === 'remote.project') {
    if (!session || session !== params.sessionId) throw new CapabilityCommandError('remote_changed', 'Remote project session changed')
    if (params.action === 'scope') return { summary: project
      ? { route: 'remote', alias: project.alias, root: project.root, revision: project.revision }
      : { route: 'local' } }
    if (!project || params.revision !== project.revision || params.action !== 'execute') throw new CapabilityCommandError('remote_changed', 'Remote project changed')
  }
  const owner = host.approvalOwner()
  const cwd = host.cwd()
  const alias = project?.alias ?? (typeof params.target === 'string' ? params.target.replace(/^@/, '') : '')
  const computers = remoteController()
  const targets = (await remoteTargets(computers)).filter(entry => entry.alias === alias)
  const target = targets[0]
  if (!session || targets.length !== 1 || (!target.online && !target.linuxHost)) throw new CapabilityCommandError('remote_target_unavailable', 'Unknown, ambiguous or offline target. Check yan remote ssh.')
  const check = async (activeSignal = signal) => {
    const current = (await remoteTargets(computers)).find(entry => entry.id === target.id)
    const now = host.approvalOwner()
    activeSignal?.throwIfAborted()
    if (project && (target.id !== project.id || projectForSession(session)?.revision !== project.revision)) throw new CapabilityCommandError('remote_changed', 'Remote project binding changed')
    if (session !== host.session().sessionId || now.instanceId !== owner.instanceId || now.generation !== owner.generation || cwd !== host.cwd() || current?.alias !== alias || (!current.online && !current.linuxHost)) throw new CapabilityCommandError('remote_changed', 'Session or remote computer changed')
  }
  const approve = async (operation: Record<string, unknown>, foreground = false) => {
    const detail = JSON.stringify({ target: alias, name: target.nickname, computer: target.computer, ...operation }, null, 2)
    if (detail.length > APPROVAL_DETAIL_MAX) throw new CapabilityCommandError('remote_too_long', 'Remote operation too large for approval')
    await check()
    const answer = await host.confirmDanger({
      tool: command, owner, cwd, detail, signal, sessionGrant: false, ...(foreground ? { kind: 'foreground' as const } : {}),
      reasons: [project
        ? pick(`在 @${alias} 的项目 ${project.root} 中执行 ${operation.tool}，请核对远程操作。`, `Run ${operation.tool} in @${alias}:${project.root}. Check the remote operation.`)
        : command === 'remote.transfer'
        ? pick(`与 @${alias} 传输文件。请核对方向及两端路径。`, `Transfer a file with @${alias}. Check direction and both paths.`)
        : pick(`操作 @${alias} 的桌面，窗口内容可能包含隐私。`, `Use the desktop of @${alias}. Window contents may be private.`)]
    })
    if (answer?.decision !== 'allow') throw new CapabilityCommandError('remote_denied', 'Remote operation denied. Do not retry or substitute another tool.')
    await check()
  }
  if (project) {
    const operation = projectOperation(project, params)
    await approve({ root: project.root, ...operation })
    const data = await runProjectSsh(project, operation, signal, check)
    await check()
    return { data, summary: { target: alias, tool: operation.tool } }
  }
  if (command === 'remote.transfer') {
    const plan = planTransfer(cwd, params)
    const dir = remoteControlSshDir()
    if (!target.linuxHost && !dir) throw new Error('SSH configuration unavailable')
    await approve({ ...plan })
    const batch = sftpBatch(target.linuxHost ?? alias, target.linuxHost ? undefined : join(dir!, REMOTE_SSH_CONFIG))
    const result = await transferFile(plan, async (stage, commands, activeSignal) => {
      await check(activeSignal)
      await batch(stage, commands, activeSignal)
    }, signal)
    return { data: result, summary: { target: alias, ...result } }
  }
  if (command !== 'remote.desktop' || !target.desktop || target.linuxHost) throw new CapabilityCommandError('remote_desktop_disabled', 'Desktop assistance not available on this host')
  const tool = params.tool
  const args = params.args === undefined ? {} : params.args
  if (typeof tool !== 'string' || !cuaTools.some(entry => entry.name === tool) || !args || typeof args !== 'object' || Array.isArray(args) || Object.hasOwn(args, 'save_path')) {
    throw new CapabilityCommandError('remote_desktop_invalid', 'Expected a supported desktop tool and args object')
  }
  const input = args as Record<string, unknown>
  await approve({ tool, args }, computerForeground(tool, input))
  const channel = createHash('sha256').update(JSON.stringify([session, owner])).digest('hex').slice(0, 32)
  const raw = await computers.desktop(target.id, alias, { channel, tool, args: input })
  await check()
  const images = await saveResultImages(raw, 'remote-desktop', tool, join(YAN_DIR, 'mcp-results'), false)
  const result = classifyMcpResult(raw, images.options)
  const text = wrapExternalMcpText(result.text, alias, tool)
  return { data: { text, images: images.files, toolError: result.toolError }, summary: { target: alias, tool, text: text.slice(0, 1500), images: images.files, toolError: result.toolError } }
}

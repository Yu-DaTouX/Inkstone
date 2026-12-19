// 「让别的设备连我」的 Windows 防火墙一键放行：和 SSH 一键配置走同一条提权路，
// 用户点按钮后 Windows 弹一次管理员确认（UAC），点「是」才建规则；点「否」、拿不到管理员权限、不是 Windows 都原样报回去，
// 设置页再给可复制的 netsh 命令

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { remoteFirewallRule, type RemoteFirewallRule } from '../shared/remote-control'
import type { RemoteFirewallResult } from '../shared/remote-protocol'
import { EXIT_CANCELLED, EXIT_NOT_ELEVATED, prelude, psq, runElevatedWindows, type RunElevated } from './remote-ssh-provision'

/** 先删同名规则再建，重复点或之前手动跑过 netsh 都只留一条 */
export function windowsFirewallScript(rule: RemoteFirewallRule, files: { progressFile: string; resultFile: string }): string {
  return [
    prelude(files.progressFile, files.resultFile),
    'try {',
    "  Step 'firewall'",
    `  $name = ${psq(rule.name)}`,
    '  Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule',
    `  New-NetFirewallRule -DisplayName $name -Direction Inbound -Action Allow -Protocol TCP -LocalAddress ${psq(rule.host)} -LocalPort ${rule.port} -RemoteAddress ${psq(rule.remoteIp)} | Out-Null`,
    '  $r.ok = $true',
    '} catch { $r.error = $_.Exception.Message }',
    'Done 0'
  ].join('\n')
}

export interface RemoteFirewallDeps {
  platform?: NodeJS.Platform
  runElevated?: RunElevated
  workRoot?: string
}

export async function allowRemoteFirewall(input: { host: string; port: number }, deps: RemoteFirewallDeps = {}): Promise<RemoteFirewallResult> {
  if ((deps.platform ?? process.platform) !== 'win32') return { ok: false, reason: 'unsupported' }
  const rule = remoteFirewallRule(input)
  if (!rule) return { ok: false, reason: 'invalid' }
  const work = await mkdtemp(join(deps.workRoot ?? tmpdir(), 'inkstone-firewall-'))
  try {
    const script = windowsFirewallScript(rule, { progressFile: join(work, 'progress.txt'), resultFile: join(work, 'result.json') })
    const { exitCode, result } = await (deps.runElevated ?? runElevatedWindows)(script, work, () => undefined)
    if (exitCode === EXIT_CANCELLED) return { ok: false, reason: 'declined' }
    if (exitCode === EXIT_NOT_ELEVATED || result?.error === 'not_elevated') return { ok: false, reason: 'not-elevated' }
    if (result?.ok === true) return { ok: true }
    const error = typeof result?.error === 'string' && result.error ? result.error : `exit ${exitCode}`
    return { ok: false, reason: 'failed', error: error.slice(0, 300) }
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined)
  }
}

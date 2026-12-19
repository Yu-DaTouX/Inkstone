import './lib/test-isolate.mjs'
import { runSuite } from './lib/test-suite.mjs'
import { withTestDir } from './lib/test-env.mjs'

// 防火墙一键放行：只在 Windows 上经提权（UAC）跑一段 PowerShell 建规则；Linux 上没法实测弹窗，这里用假的提权函数核对脚本和结果映射

await runSuite(import.meta.url, async (ok, compile) => {
  const M = await compile(null, {
    stdin: {
      contents: `
        export { allowRemoteFirewall, windowsFirewallScript } from './src/main/remote-firewall'
        export { EXIT_CANCELLED, EXIT_NOT_ELEVATED } from './src/main/remote-ssh-provision'
        export { remoteFirewallRule, remoteFirewallCommand } from './src/shared/remote-control'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  await withTestDir('remote-firewall', async (dir) => {
    const calls = []
    const fake = (answer) => async (script, workDir) => {
      calls.push({ script, workDir })
      return answer
    }

    const linux = await M.allowRemoteFirewall({ host: '100.101.102.103', port: 37892 }, { platform: 'linux', runElevated: fake({ exitCode: 0, result: { ok: true } }), workRoot: dir })
    ok(!linux.ok && linux.reason === 'unsupported' && calls.length === 0, '不是 Windows 时不提权，报 unsupported')

    const loop = await M.allowRemoteFirewall({ host: '127.0.0.1', port: 37892 }, { platform: 'win32', runElevated: fake({ exitCode: 0, result: { ok: true } }), workRoot: dir })
    ok(!loop.ok && loop.reason === 'invalid' && calls.length === 0, '只监听本机时不建规则、不弹提权')

    const done = await M.allowRemoteFirewall({ host: '100.101.102.103', port: 37892 }, { platform: 'win32', runElevated: fake({ exitCode: 0, result: { ok: true } }), workRoot: dir })
    ok(done.ok && calls.length === 1, '点一次只经一次提权')
    const script = calls[0].script
    ok(/IsInRole\(\[Security\.Principal\.WindowsBuiltInRole\]::Administrator\)/.test(script), '脚本先确认真的拿到管理员权限（UAC 关着时不会悄悄以普通权限跑）')
    ok(script.includes("-LocalAddress '100.101.102.103'") && script.includes('-LocalPort 37892') && script.includes("-RemoteAddress '100.64.0.0/10'"), '只放行监听地址和端口，来源限定 Tailscale 网段')
    ok(script.indexOf('Remove-NetFirewallRule') < script.indexOf('New-NetFirewallRule'), '先删同名规则再建，重复点只留一条')
    ok(script.includes("'Inkstone remote (37892)'") && M.remoteFirewallCommand({ host: '100.101.102.103', port: 37892 }).includes('name="Inkstone remote (37892)"'), '一键放行和手动 netsh 命令用同一个规则名')

    const lan = M.windowsFirewallScript(M.remoteFirewallRule({ host: '192.168.1.5', port: 37892 }), { progressFile: 'p', resultFile: 'r' })
    ok(lan.includes("-RemoteAddress 'LocalSubnet'"), '局域网地址来源限定本地子网')

    const declined = await M.allowRemoteFirewall({ host: '26.1.2.3', port: 37892 }, { platform: 'win32', runElevated: fake({ exitCode: M.EXIT_CANCELLED, result: null }), workRoot: dir })
    ok(!declined.ok && declined.reason === 'declined', 'UAC 里点「否」报 declined')
    const notAdmin = await M.allowRemoteFirewall({ host: '26.1.2.3', port: 37892 }, { platform: 'win32', runElevated: fake({ exitCode: M.EXIT_NOT_ELEVATED, result: { error: 'not_elevated' } }), workRoot: dir })
    ok(!notAdmin.ok && notAdmin.reason === 'not-elevated', '拿不到管理员权限报 not-elevated')
    const failed = await M.allowRemoteFirewall({ host: '26.1.2.3', port: 37892 }, { platform: 'win32', runElevated: fake({ exitCode: 0, result: { ok: false, error: 'Access is denied' } }), workRoot: dir })
    ok(!failed.ok && failed.reason === 'failed' && failed.error === 'Access is denied', '建规则失败把原因带回去')
  })
})

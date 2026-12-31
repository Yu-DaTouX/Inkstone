import './lib/test-isolate.mjs'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite, electronStub } from './lib/test-suite.mjs'

// SSH 完全控制：配对设备的附加开关。测试只用临时目录和模拟提权，不改系统服务或防火墙；
// 控制端自己生成钥匙，经已配对的隧道把公钥交给被控端，被控端打开开关后 info 才带出 SSH 目标


function sampleKey() {
  const { publicKey } = generateKeyPairSync('ed25519')
  const x = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')
  const str = (b) => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]) }
  return `ssh-ed25519 ${Buffer.concat([str(Buffer.from('ssh-ed25519')), str(x)]).toString('base64')}`
}

const DEVICE = 'device-0123abcd-4567-89ab-cdef-0123456789ab'

await runSuite(import.meta.url, async (ok, compile) => {
  const S = await compile(null, {
    stdin: {
      contents: `
        export * from './src/shared/remote-ssh'
        export { atomicWriteFile } from './src/main/atomic-write'
        export { createRemoteControlSsh, encodeOpenSshPrivateKey, windowsSshCandidates, windowsSshExecutable } from './src/main/remote-control-ssh'
        export { directTunnelHost } from './src/main/remote-computers'
        export { remoteSshAgentSummary, removeRemoteSshTarget, setRemoteSshTunnelPort, writeRemoteSshConfig } from './src/main/remote-control-ssh-targets'
        export { RemoteDeviceStore } from './src/main/remote-devices'
        export { localSshInfo, RemoteAccess } from './src/main/remote-access'
        export * from './src/main/remote-ssh-provision'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    plugins: [electronStub()]
  })

  // 1. 公钥和主机公钥只认格式正确的
  const key = sampleKey()
  ok(S.parseSshEd25519PublicKey(`${key} someone@pc`) === key, 'ed25519 公钥去掉注释后保留')
  ok(S.parseSshEd25519PublicKey(key.replace('ssh-ed25519', 'ssh-rsa')) === null, '类型不是 ed25519 的公钥拒绝')
  ok(S.parseSshEd25519PublicKey(`ssh-ed25519 ${Buffer.alloc(51).toString('base64')}`) === null, 'base64 里类型不对的公钥拒绝')
  ok(S.parseSshEd25519PublicKey(`${key}\nfrom="*" ${key}`) === key && S.parseSshEd25519PublicKey(`${key}x`) === null, '换行注入和坏 base64 不会混进授权行')
  ok(S.parseSshHostKey(key) === key && S.parseSshHostKey('ssh-dss AAAA') === null, '主机公钥只认常见类型')

  // 2. 授权行和命令
  ok(S.remoteSshKeyTag(DEVICE) === `inkstone-${DEVICE}` && S.remoteSshKeyTag("device-x';rm") === null, '设备标记只认正规设备 id')
  ok(S.remoteSshSourceRange('100.101.1.2') === '100.64.0.0/10' && S.remoteSshSourceRange('26.3.4.5') === '26.0.0.0/8' && S.remoteSshSourceRange('192.168.7.9') === '192.168.7.0/24', '来源网段按 Tailscale、Radmin、局域网收紧')
  ok(S.remoteSshSourceRange('127.0.0.1') === null && S.remoteSshSourceRange('nope') === null, '本机和坏地址不给网段')
  ok(S.remoteSshSourceRange('172.25.9.193', 20) === '172.25.0.0/20' && S.remoteSshSourceRange('192.168.3.200', 23) === '192.168.2.0/23' && S.remoteSshSourceRange('10.1.2.3', 8) === '10.0.0.0/8', '局域网按网卡实际前缀算网段（WSL 是 /20，宿主 172.25.0.1 在内）')
  ok(S.remoteSshSourceRange('192.168.7.9', 32) === '192.168.7.0/24' && S.remoteSshSourceRange('192.168.7.9', 4) === '192.168.7.0/24' && S.remoteSshSourceRange('100.101.1.2', 24) === '100.64.0.0/10', '前缀不合理时退回 /24；Tailscale 等固定网段不受前缀影响')
  ok(S.remoteSshAuthorizedLine({ publicKey: key, deviceId: DEVICE, host: '172.25.9.193', prefix: 20 }).includes('from="172.25.0.0/20,127.0.0.1"'), '授权行用实际前缀，并放行经加密隧道从本机转进来的连接')
  const tunnelLine = S.remoteSshAuthorizedLine({ publicKey: key, deviceId: DEVICE, host: '127.0.0.1' })
  ok(tunnelLine === `restrict,pty,from="127.0.0.1" ${key} inkstone-${DEVICE}` && S.remoteSshAuthorizedLine({ publicKey: key, deviceId: DEVICE, host: '' }).includes('from="127.0.0.1"'), '只开中转（远程服务只听本机）时只放行本机来源')
  const tunnelSetup = S.remoteSshSetup({ platform: 'windows', publicKey: key, deviceId: DEVICE, host: '127.0.0.1' })
  ok(tunnelSetup?.limitedToNetwork === true && tunnelSetup.firewall === null, '只开中转时不开防火墙，来源仍算限定过')
  const posixAdd = S.remoteSshSetup({ platform: 'linux', publicKey: key, deviceId: DEVICE, host: '192.168.7.9', prefix: 16 }).addKey
  ok(posixAdd.includes('from="192.168.0.0/16,127.0.0.1"') && posixAdd.includes('tail -c1') && posixAdd.includes('restorecon'), 'Linux 加钥匙命令：按实际前缀、补齐末尾换行、SELinux 下恢复上下文')
  const posixRemove = S.remoteSshRemoveCommand('linux', DEVICE)
  ok(posixRemove.includes(`'/inkstone-${DEVICE}/d'`) && posixRemove.endsWith('&& rm -f ~/.ssh/authorized_keys.bak'), 'Linux/mac 删除命令不留下含公钥的 .bak')
  const line = S.remoteSshAuthorizedLine({ publicKey: key, deviceId: DEVICE, host: '100.101.1.2' })
  ok(line === `restrict,pty,from="100.64.0.0/10,127.0.0.1" ${key} inkstone-${DEVICE}`, '授权行关掉转发，只开终端，并限定来源网段和本机')
  const win = S.remoteSshSetup({ platform: 'windows', publicKey: key, deviceId: DEVICE, host: '100.101.1.2' })
  ok(win?.install?.includes('OpenSSH.Server') && win.addKey.includes('S-1-5-32-544') && win.addKey.includes(line), 'Windows 给出装服务和加钥匙的命令')
  ok(win?.firewall?.includes('-LocalAddress 100.101.1.2') && win.firewall.includes('-RemoteAddress 100.64.0.0/10'), 'Windows 防火墙命令收紧到虚拟网段')
  ok(win?.remove.includes(`inkstone-${DEVICE}`) && win.limitedToNetwork, '删除命令按设备标记找那一行')
  ok(win.remove.includes('IsInRole') && win.remove.includes('Run PowerShell as administrator') && win.remove.includes("$ErrorActionPreference = 'Stop'"), 'Windows 手动清理先检查管理员权限，读取失败时停止')
  const tag = `inkstone-${DEVICE}`
  const unrelated = `# 其他设备\r\n\r\n${line}-other\r\n`
  await withTestDir('inkstone-ssh-user-clean-', async (dir) => {
    const file = join(dir, 'fixture.txt')
    await writeFile(file, `${line}\r\n${unrelated}${line}`)
    await S.editUserKeyFile(file, tag, null)
    ok(await readFile(file, 'utf8') === unrelated, '删除用户授权时保留相似标记、中文和空行')
    await S.editUserKeyFile(file, tag, null)
    ok(await readFile(file, 'utf8') === unrelated, '再次清理已删除的授权不改变文件')
  })
  const lan = S.remoteSshSetup({ platform: 'windows', publicKey: key, deviceId: DEVICE, host: '192.168.7.9' })
  ok(lan?.firewall?.includes('-RemoteAddress LocalSubnet'), '局域网的防火墙来源用本地子网')
  const mac = S.remoteSshSetup({ platform: 'mac', publicKey: key, deviceId: DEVICE, host: '26.3.4.5' })
  ok(mac?.install === 'sudo systemsetup -setremotelogin on' && mac.addKey.includes('~/.ssh/authorized_keys') && mac.firewall === null, 'macOS 给出开远程登录和加钥匙的命令')
  ok(S.remoteSshSetup({ platform: 'linux', publicKey: key, deviceId: DEVICE, host: '26.3.4.5' })?.install === null, 'Linux 不给安装命令')
  ok(S.remoteSshSetup({ platform: 'windows', publicKey: 'bad', deviceId: DEVICE, host: '26.3.4.5' }) === null, '坏公钥不出命令')
  const noRange = S.remoteSshSetup({ platform: 'windows', publicKey: key, deviceId: DEVICE, host: '0.0.0.0' })
  ok(noRange?.limitedToNetwork === false && noRange.firewall === null && !noRange.addKey.includes('from='), '认不出网络时不限定来源，也不给防火墙命令')

  // 3. 控制端私钥是 OpenSSH 能读的格式
  if (existsSync('/usr/bin/ssh-keygen') || process.platform === 'win32') {
    await withTestDir('inkstone-ssh-key-', async (dir) => {
      const ssh = S.createRemoteControlSsh({ dir, platform: 'linux', allowedHost: () => true })
      const pub = await ssh.publicKey()
      ok(S.parseSshEd25519PublicKey(pub) === pub, '控制端生成合法的 ed25519 公钥')
      ok((await ssh.publicKey()) === pub, '再次取公钥用同一把钥匙')
      const derived = execFileSync('ssh-keygen', ['-y', '-f', join(dir, 'id_ed25519')], { encoding: 'utf8' }).trim()
      ok(derived.startsWith(pub), 'ssh-keygen 能读私钥并推出同一把公钥')
      if (process.platform !== 'win32') ok(((await stat(join(dir, 'id_ed25519'))).mode & 0o077) === 0, '私钥文件只有本人可读')
      else {
        const key = join(dir, 'id_ed25519')
        const acl = execFileSync('icacls', [key], { encoding: 'utf8' })
        const entries = acl.split(/\r?\n/).map((line) => line.replace(key, '').trim()).filter((line) => line.includes(':('))
        const me = execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), { encoding: 'utf8', windowsHide: true }).trim().toLowerCase()
        // 新建文件的默认 DACL 自带 SYSTEM 与 Administrators 两条显式授权，OpenSSH 认可这两者，同 test-credentials-vault
        const allowed = new Set([me, 'nt authority\\system', 'builtin\\administrators'])
        const principals = entries.map((line) => line.replace(/:(\([^)]*\))+$/, '').trim().toLowerCase())
        ok(!acl.includes('(I)') && principals.includes(me) && principals.every((name) => allowed.has(name)), '私钥不继承目录权限，只授权本人与系统自身', `${me}\n${acl}`)
      }
    })
    await withTestDir('inkstone-ssh-key-old-', async (dir) => {
      const calls = []
      const first = S.createRemoteControlSsh({ dir, platform: 'linux', allowedHost: () => true, restrictFile: async (file) => { calls.push(file) } })
      await first.publicKey()
      const again = S.createRemoteControlSsh({ dir, platform: 'linux', allowedHost: () => true, restrictFile: async (file) => { calls.push(file) } })
      await again.publicKey()
      ok(calls.length === 2 && calls[0].endsWith('.tmp') && calls[1] === join(dir, 'id_ed25519'), '新钥匙写入前收紧，已有的钥匙再取时补收紧', calls)
      const publicFile = join(dir, 'id_ed25519.pub')
      const before = await first.publicKey()
      const reopen = () => S.createRemoteControlSsh({ dir, platform: 'linux', allowedHost: () => true, restrictFile: async () => {} })
      const { default: io } = await import('node:fs/promises')
      const { syncBuiltinESMExports } = await import('node:module')
      const original = io.readFile
      let injected = false
      io.readFile = async (file, ...args) => {
        if (!injected && file === publicFile) {
          injected = true
          throw Object.assign(new Error('synthetic EBUSY'), { code: 'EBUSY' })
        }
        return original(file, ...args)
      }
      syncBuiltinESMExports()
      try {
        await reopen().publicKey().catch(() => undefined)
      } finally {
        io.readFile = original
        syncBuiltinESMExports()
      }
      ok(injected && await reopen().publicKey() === before, '公钥临时不可读不能静默更换已经登记的 SSH 身份')

      const privateFile = join(dir, 'id_ed25519')
      await rm(publicFile)
      ok(await reopen().publicKey() === before && (await readFile(publicFile, 'utf8')).startsWith(before), '公钥缺失时从原私钥恢复同一身份')
      await writeFile(publicFile, 'broken')
      ok(await reopen().publicKey() === before && (await readFile(publicFile, 'utf8')).startsWith(before), '公钥损坏时从原私钥恢复同一身份')
      await rm(privateFile)
      const next = await reopen().publicKey()
      const saved = (await readdir(dir)).filter(name => name.startsWith('id_ed25519.pub.'))
      ok(next !== before && (await Promise.all(saved.map(name => readFile(join(dir, name), 'utf8')))).some(line => line.startsWith(before)), '仅剩公钥时先旁置孤件再创建新身份')
      await writeFile(privateFile, 'broken')
      const failure = await reopen().publicKey().then(() => null, error => error)
      ok(failure?.message.includes('SSH') && await readFile(privateFile, 'utf8') === 'broken', '私钥损坏时保留原件并报告 SSH 错误')

      const failing = S.createRemoteControlSsh({ dir: join(dir, 'fresh'), platform: 'linux', allowedHost: () => true, restrictFile: async () => { throw new Error('acl') } })
      ok(await failing.publicKey().then(() => false, () => true) && !existsSync(join(dir, 'fresh', 'id_ed25519')), '收紧失败时不留下权限过宽的私钥')
    })
  }

  await withTestDir('inkstone-ssh-no-links-', async (dir) => {
    const { default: io } = await import('node:fs/promises')
    const { syncBuiltinESMExports } = await import('node:module')
    const original = io.link
    const sizes = []
    const restrictFile = async (file) => { sizes.push((await stat(file)).size) }
    io.link = async () => { throw Object.assign(new Error('no links'), { code: 'ENOTSUP' }) }
    syncBuiltinESMExports()
    try {
      const make = (folder, restrict) => S.createRemoteControlSsh({ dir: folder, platform: 'linux', allowedHost: () => true, restrictFile: restrict })
      await make(dir, restrictFile).publicKey()
      ok(sizes.length === 2 && sizes.every(size => size === 0), '无硬链接时私钥临时文件和目标都先收紧再写')
      const target = join(dir, 'new.json')
      await S.atomicWriteFile(target, 'first', { createOnly: true })
      const code = await S.atomicWriteFile(target, 'second', { createOnly: true }).then(() => '', error => error.code)
      ok(code === 'EEXIST' && await readFile(target, 'utf8') === 'first', '不支持硬链接的目录也不能覆盖已有文件')
      const failed = join(dir, 'failed')
      await make(failed, async file => { if (!file.endsWith('.tmp')) throw new Error('fixture') }).publicKey().catch(() => undefined)
      ok((await readdir(failed)).length === 0, '独占创建后权限收紧失败不留半件')
    } finally {
      io.link = original
      syncBuiltinESMExports()
    }
  })

  // 4. 控制端打开 SSH：每台电脑一个固定别名，写进同一份配置；直连只连直连过的主机，经中继走本机隧道入口
  await withTestDir('inkstone-ssh-open-', async (dir) => {
    const launches = []
    const allowed = new Set(['100.101.1.2'])
    const tunnelCalls = []
    const make = (platform, exe = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe', extra = {}) => S.createRemoteControlSsh({
      dir, platform, allowedHost: (h) => allowed.has(h), launch: (file, args, verbatim) => launches.push({ file, args, verbatim }), sshExecutable: () => exe, linuxTerminal: () => null,
      openTunnel: async (alias) => { tunnelCalls.push(alias); return 40123 }, ...extra
    })
    const HOST_KEY = 'A'.repeat(43)
    const target = { host: '100.101.1.2', user: 'yu', port: 22, hostKeys: [key, 'garbage'], computer: 'Work PC', hostKey: HOST_KEY }
    const configFile = join(dir, 'config')
    const linux = await make('linux').open(target)
    ok(!linux.ok && linux.command === `ssh -F "${configFile}" inkstone-work-pc` && launches.length === 0, '非 Windows 给出可复制的 ssh 命令，用按电脑名起的固定别名')
    const config = await readFile(configFile, 'utf8')
    ok(config.includes('Host inkstone-work-pc') && config.includes('HostName 100.101.1.2') && config.includes('Port 22') && config.includes('User yu') && config.includes('IdentitiesOnly yes') && config.includes('StrictHostKeyChecking yes'), '专用配置只用砚自己的钥匙，并核对主机公钥')
    ok(config.includes('ForwardAgent no') && config.includes('PasswordAuthentication no') && config.includes('BatchMode yes') && config.includes('HostKeyAlias inkstone-work-pc'), '专用配置关掉代理转发和密码登录，agent 用时不会停在提问上')
    const known = await readFile(join(dir, 'known_hosts-inkstone-work-pc'), 'utf8')
    ok(known.trim() === `inkstone-work-pc ${key}`, 'known_hosts 只写合法的主机公钥，按别名记，直连和中继共用')
    const winRes = await make('win32').open(target)
    ok(winRes.ok && launches.length === 1 && launches[0].verbatim && launches[0].args[0].startsWith('/d /c start "Inkstone SSH" cmd /d /c ""C:\\Windows\\System32\\OpenSSH\\ssh.exe" -F ') && launches[0].args[0].endsWith(' inkstone-work-pc || pause"'), 'Windows 经 cmd start 开一个新的 SSH 终端窗口，连不上时停住显示原因')
    ok((await make('win32').open({ ...target, host: '26.9.9.9' })).ok === false && launches.length === 1, '没直连过的地址不能连')
    ok((await make('win32').open({ ...target, user: 'a" & calc & "' })).ok === false && launches.length === 1, '用户名带特殊字符拒绝')
    ok((await make('win32').open({ ...target, port: 70000 })).ok === false, '坏端口拒绝')
    ok((await make('win32').open({ ...target, hostKey: 'x' })).ok === false, '没有被控端主机身份时拒绝')
    const noExe = await make('win32', null).open(target)
    ok(!noExe.ok && noExe.code === 'no-client' && !!noExe.command && launches.length === 1, '没有 OpenSSH 客户端时标出 no-client，可一键安装')
    const term = await make('linux', null, { linuxTerminal: () => '/usr/bin/x-terminal-emulator' }).open(target)
    ok(term.ok && launches.length === 2 && launches[1].file === '/usr/bin/x-terminal-emulator' && launches[1].args.join(' ') === `-e ssh -F ${configFile} inkstone-work-pc` && !launches[1].verbatim, 'Linux 有终端程序时直接开窗口，参数不经 shell')
    const macRes = await make('darwin').open(target)
    const macFile = join(dir, 'open-inkstone-work-pc.command')
    const macText = await readFile(macFile, 'utf8')
    ok(macRes.ok && launches.length === 3 && launches[2].file === '/usr/bin/open' && launches[2].args[0] === '-a' && launches[2].args[1] === 'Terminal' && launches[2].args[2] === macFile, 'macOS 交给「终端」打开一个 .command 文件')
    const hostRes = await make('win32').openHost('devbox')
    ok(hostRes.ok && hostRes.command === 'ssh devbox' && launches.at(-1).args[0] === '/d /c start "Inkstone SSH" cmd /d /c ""C:\\Windows\\System32\\OpenSSH\\ssh.exe" devbox || pause"', 'Linux 主机用本机自己的 SSH 配置打开终端', launches.at(-1))
    const opened = launches.length
    ok(!(await make('win32').openHost('-oProxyCommand=x')).ok && !(await make('win32').openHost('a b')).ok && launches.length === opened, '像选项或带空格的主机名不会启动终端')
    ok(macText === `#!/bin/sh\nexec ssh -F '${configFile}' inkstone-work-pc\n`, '.command 文件只跑这一条 ssh，路径用单引号')
    if (process.platform !== 'win32') ok(((await stat(macFile)).mode & 0o077) === 0, '.command 文件只有本人能读能跑')

    // 经中继：没有地址，同一台电脑别名不变，配置指向本机隧道入口
    const relay = await make('linux').prepare({ ...target, host: '' })
    const relayConfig = await readFile(configFile, 'utf8')
    ok(relay.ok && relay.alias === 'inkstone-work-pc' && tunnelCalls.join() === 'inkstone-work-pc', '经中继时开本机隧道入口，别名和直连一样')
    ok(relayConfig.includes('HostName 127.0.0.1') && relayConfig.includes('Port 40123') && relayConfig.includes('StrictHostKeyChecking yes'), '经中继的配置连本机入口，仍按别名核对主机公钥')
    ok((await S.createRemoteControlSsh({ dir, platform: 'linux', allowedHost: () => true }).prepare({ ...target, host: '' })).ok === false, '没有隧道入口的地方不能经中继')
    const noEntry = await make('linux', undefined, { openTunnel: async () => null }).prepare({ ...target, host: '' })
    ok(!noEntry.ok, '入口开不出来时报错')
    const other = await make('linux').prepare({ ...target, hostKey: 'B'.repeat(43), hostKeys: [] })
    ok(other.ok && other.alias.startsWith('inkstone-work-pc-') && other.alias !== 'inkstone-work-pc', '同名的另一台电脑别名加主机身份摘要区分')
    ok((await readFile(configFile, 'utf8')).includes(`Host ${other.alias}`) && (await readFile(configFile, 'utf8')).includes('Host inkstone-work-pc'), '两台电脑都留在同一份配置里')
    const summary = await S.remoteSshAgentSummary(dir)
    const relayEntry = summary.targets.find((t) => t.alias === 'inkstone-work-pc')
    ok(summary.config === configFile && relayEntry?.via === 'relay' && relayEntry.ready === true && relayEntry.command.includes(`-F "${configFile}" inkstone-work-pc`), 'agent 能列出别名、配置和用法')
    S.setRemoteSshTunnelPort('inkstone-work-pc', null)
    await S.writeRemoteSshConfig(dir)
    ok((await readFile(configFile, 'utf8')).includes('Port 1\n') && (await S.remoteSshAgentSummary(dir)).targets.find((t) => t.alias === 'inkstone-work-pc')?.ready === false, '隧道入口关了以后中继的别名标成不可用，配置不再指向旧入口')
    ok((await S.remoteSshAgentSummary(null)).targets.length === 0, '没配对过其他电脑时没有目标')

    // 装客户端：假的提权，看用户拒绝、UAC 关闭、装上、装不上
    const elevated = []
    const fake = (exitCode, result) => async (script, work) => { elevated.push({ script, work }); return { exitCode, result } }
    ok((await make('linux', null).installClient()).reason === 'unsupported', '非 Windows 不装客户端')
    ok((await make('win32').installClient()).ok === true && elevated.length === 0, '已有客户端就不再提权')
    ok((await make('win32', null, { runElevated: fake(1_001_223, null) }).installClient()).reason === 'declined', '管理员确认里点「否」算用户拒绝')
    ok((await make('win32', null, { runElevated: fake(5, { error: 'not_elevated' }) }).installClient()).reason === 'not-elevated', 'UAC 关闭又不是管理员时说明原因')
    const failed = await make('win32', null, { runElevated: fake(0, { ok: false, error: 'boom' }) }).installClient()
    ok(failed.reason === 'install-failed' && failed.error === 'boom', '装不上时带出错误')
    ok((await make('win32', null, { runElevated: fake(0, { ok: true }) }).installClient()).ok === true, '装上了')
    const clientScript = elevated[0].script
    ok(clientScript.includes("'OpenSSH.Client*'") && clientScript.includes("'ADDLOCAL=Client'") && clientScript.includes('Get-AuthenticodeSignature') && !clientScript.includes('sshd') && !clientScript.includes('NetFirewallRule'), '客户端安装脚本只装客户端，不碰 sshd 和防火墙')
    ok(clientScript.includes('IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'), '客户端安装脚本也先确认拿到了管理员权限')
    ok(!existsSync(elevated[0].work), '提权用的临时目录用完就删')

    // 找 ssh.exe：系统自带 → 微软安装包 → Git → PATH
    const env = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\yu\\AppData\\Local', Path: 'C:\\Tools;relative\\dir;"C:\\Quoted"' }
    const cands = S.windowsSshCandidates(env)
    ok(cands[0] === join('C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') && cands[1] === join('C:\\Program Files', 'OpenSSH', 'ssh.exe') && cands[2] === join('C:\\Program Files', 'Git', 'usr', 'bin', 'ssh.exe'), '先找系统自带的，再找微软安装包和 Git 带的')
    ok(cands.includes(join('C:\\Tools', 'ssh.exe')) && cands.includes(join('C:\\Quoted', 'ssh.exe')) && !cands.some((c) => c.startsWith('relative')), 'PATH 里只认绝对路径')
    ok(S.windowsSshExecutable((f) => f === join('C:\\Program Files', 'Git', 'usr', 'bin', 'ssh.exe'), env) === join('C:\\Program Files', 'Git', 'usr', 'bin', 'ssh.exe'), '只有 Git 带的 ssh 时也能用')
    ok((await readFile(join(dir, 'config'), 'utf8')).split('Host ').some((block) => block.includes('-work-pc-') && block.includes('StrictHostKeyChecking accept-new')), '拿不到主机公钥时第一次连接记住对方')
    ok(await S.removeRemoteSshTarget(dir, 'B'.repeat(43)) === other.alias, '移除电脑时删掉它的 SSH 别名')
    ok(!(await readFile(configFile, 'utf8')).includes(`Host ${other.alias}\n`) && (await readFile(configFile, 'utf8')).includes('Host inkstone-work-pc\n'), '只删这一台，另一台留在配置里')
    ok(await S.removeRemoteSshTarget(dir, 'C'.repeat(43)) === null, '没登记过的电脑删不到别名')
  })

  ok(S.directTunnelHost('ws://100.101.1.2:37892/remote/v1/tunnel') === '100.101.1.2' && S.directTunnelHost('wss://relay.example/v1/join/abc') === null, '只有直连隧道算作可 SSH 的主机')

  // 5. 设备表：公钥、开关、吊销
  await withTestDir('inkstone-ssh-store-', async (dir) => {
    const store = new S.RemoteDeviceStore(dir)
    await store.list()
    const paired = await store.pair(store.startPairing().code, '书房电脑')
    const id = paired.device.id
    ok(!(await store.setSsh(id, true)), '没有公钥时打不开 SSH')
    ok((await store.setSshKey(id, 'nope')).error === 'invalid_key', '坏公钥拒绝')
    ok((await store.setSshKey('device-missing', key)).error === 'not_found', '不存在的设备拒绝')
    ok((await store.setSshKey(id, `${key} c`)).changed === true, '设备交来公钥')
    ok(await store.setSsh(id, true), '有公钥后能打开 SSH')
    ok((await store.list()).find((d) => d.id === id)?.ssh === true, '开关存进设备表')
    ok((await store.setSshKey(id, key)).changed === false && (await store.list()).find((d) => d.id === id)?.ssh === true, '同一把公钥再交一次不影响开关')
    const other = sampleKey()
    await store.setSshKey(id, other)
    ok((await store.list()).find((d) => d.id === id)?.ssh === false, '换了钥匙开关自动关掉')
    await store.setSsh(id, true)
    await store.revoke(id)
    const revoked = (await store.list()).find((d) => d.id === id)
    ok(revoked?.ssh === false && revoked.sshPublicKey === other, '吊销后 SSH 关掉，公钥留着用来给删除命令')
    ok(!(await store.setSsh(id, true)), '吊销的设备不能再打开 SSH')
    const reloaded = new S.RemoteDeviceStore(dir)
    ok((await reloaded.list()).find((d) => d.id === id)?.ssh === false, '重新读盘后开关仍是关的')
  })

  // 6. 读 sshd 主机公钥
  await withTestDir('inkstone-ssh-hostkeys-', async (dir) => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(dir, 'a.pub'), `${key} root@pc\n`, 'utf8')
    await writeFile(join(dir, 'b.pub'), 'garbage\n', 'utf8')
    const info = await S.localSshInfo([join(dir, 'a.pub'), join(dir, 'b.pub'), join(dir, 'missing.pub')])
    ok(info.port === 22 && info.hostKeys.length === 1 && info.hostKeys[0] === key && typeof info.user === 'string' && info.user.length > 0, '被控端读出本机用户名和合法的主机公钥')
  })

  // 7. 识别已有的 OpenSSH：服务种类、sshd_config、授权文件位置
  ok(S.sshServiceKind('C:\\Windows\\System32\\OpenSSH\\sshd.exe') === 'capability', '系统可选功能装的 sshd')
  ok(S.sshServiceKind('"C:\\Program Files\\OpenSSH\\sshd.exe"') === 'win32-openssh' && S.sshServiceKind('C:\\Program Files\\OpenSSH-Win64\\sshd.exe') === 'win32-openssh', 'MSI 和 GitHub 压缩包装的 Win32-OpenSSH')
  ok(S.sshServiceKind('C:\\cygwin64\\bin\\cygrunsrv.exe') === 'cygwin' && S.sshServiceKind('C:\\Program Files\\Git\\usr\\bin\\sshd.exe') === 'git', 'Cygwin 和 Git for Windows 的 sshd')
  ok(S.sshServiceKind('D:\\tools\\sshd.exe') === 'other', '认不出的 sshd')
  ok(S.pickSshService('{"Name":"sshd","PathName":"C:\\\\Windows\\\\System32\\\\OpenSSH\\\\sshd.exe","State":"Running","StartMode":"Auto"}')?.state === 'Running', '服务查询只有一个结果时也能读')
  ok(S.pickSshService('[{"Name":"cygsshd","PathName":"C:\\\\cygwin64\\\\bin\\\\cygrunsrv.exe","State":"Running"},{"Name":"sshd","PathName":"C:\\\\Windows\\\\System32\\\\OpenSSH\\\\sshd.exe","State":"Stopped"}]')?.name === 'sshd', '同时有几个时优先名叫 sshd 的')
  ok(S.pickSshService('') === null && S.pickSshService('not json') === null && S.pickSshService('[{"Name":"Spooler","PathName":"spoolsv.exe"}]') === null, '没有 sshd 服务')

  const stock = [
    '#Port 22',
    'AuthorizedKeysFile\t.ssh/authorized_keys',
    'Subsystem\tsftp\tsftp-server.exe',
    'Match Group administrators',
    '       AuthorizedKeysFile __PROGRAMDATA__/ssh/administrators_authorized_keys'
  ].join('\r\n')
  const parsed = S.parseSshdConfig(stock)
  ok(parsed.port === 22 && parsed.authorizedKeysFiles[0] === '.ssh/authorized_keys' && parsed.adminAuthorizedKeysFiles?.[0] === '__PROGRAMDATA__/ssh/administrators_authorized_keys', '读出 Windows 自带配置的授权文件和管理员块')
  const custom = S.parseSshdConfig('Port 2222\nPort 3333\nListenAddress 100.64.1.1\nPubkeyAuthentication no\nAuthorizedKeysFile "%h/my keys" .ssh/other\nMatch User bob\n  Port 9\n  AuthorizedKeysFile /x')
  ok(custom.port === 2222 && custom.listenAddresses[0] === '100.64.1.1' && !custom.pubkeyAuthentication, '端口取第一次出现的值，Match 块里的不算')
  ok(custom.authorizedKeysFiles[0] === '%h/my keys' && custom.adminAuthorizedKeysFiles === null, '带引号的授权文件路径和没有管理员块')
  ok(S.parseSshdConfig(null).port === 22 && S.parseSshdConfig('Port=2200').port === 2200, '没有配置用默认值，也认 key=value 写法')
  const ctx = { home: 'C:\\Users\\yu', user: 'yu', programData: 'C:\\ProgramData' }
  ok(S.resolveAuthorizedKeysPath('.ssh/authorized_keys', ctx) === 'C:\\Users\\yu\\.ssh\\authorized_keys', '相对路径相对用户主目录')
  ok(S.resolveAuthorizedKeysPath('__PROGRAMDATA__/ssh/administrators_authorized_keys', ctx) === 'C:\\ProgramData\\ssh\\administrators_authorized_keys', '展开 __PROGRAMDATA__')
  ok(S.resolveAuthorizedKeysPath('%h/keys/%u', ctx) === 'C:\\Users\\yu\\keys\\yu' && S.resolveAuthorizedKeysPath('%k', ctx) === null && S.resolveAuthorizedKeysPath('none', ctx) === null, '展开 %h、%u，认不出的写法不猜')

  const base = { service: null, configText: null, isAdmin: true, ...ctx }
  const running = { name: 'sshd', path: 'C:\\Windows\\System32\\OpenSSH\\sshd.exe', state: 'Running', startMode: 'Auto' }
  const fresh = S.planWindowsSsh(base, '100.101.1.2')
  ok(fresh.ok && fresh.plan.install && fresh.plan.keyFileElevated && fresh.plan.keyFile.endsWith('administrators_authorized_keys') && fresh.plan.port === 22, '没有 sshd 的管理员账户：安装，钥匙写进管理员授权文件')
  const standard = S.planWindowsSsh({ ...base, isAdmin: false }, '100.101.1.2')
  ok(standard.ok && !standard.plan.keyFileElevated && standard.plan.keyFile === 'C:\\Users\\yu\\.ssh\\authorized_keys', '普通账户：钥匙写进自己的授权文件，不用提权写')
  const existing = S.planWindowsSsh({ ...base, service: running, configText: 'Port 2222\nAuthorizedKeysFile .ssh/authorized_keys' }, '100.101.1.2')
  ok(existing.ok && !existing.plan.install && !existing.plan.start && existing.plan.port === 2222 && existing.plan.keyFile.endsWith('.ssh\\authorized_keys'), '已有 sshd：不重装，按它的端口；去掉了管理员块的配置就写用户授权文件')
  const stopped = S.planWindowsSsh({ ...base, service: { ...running, path: 'C:\\Program Files\\OpenSSH\\sshd.exe', state: 'Stopped' }, configText: stock }, '26.3.4.5')
  ok(stopped.ok && stopped.plan.start && stopped.plan.serviceKind === 'win32-openssh' && stopped.plan.keyFileElevated, '已装但没运行的 MSI 版：只启动，用它的管理员授权文件')
  const cyg = S.planWindowsSsh({ ...base, service: { ...running, path: 'C:\\cygwin64\\bin\\cygrunsrv.exe' } }, '100.101.1.2')
  ok(!cyg.ok && cyg.reason === 'foreign-sshd', 'Cygwin 的 sshd 不自动配置')
  ok(S.planWindowsSsh({ ...base, service: running, configText: 'PubkeyAuthentication no' }, '100.101.1.2').reason === 'pubkey-off', '关了公钥登录的配置不自动改')
  ok(S.planWindowsSsh(base, '0.0.0.0').reason === 'no-range', '认不出网段时不自动配置')
  const listen = S.planWindowsSsh({ ...base, service: running, configText: 'ListenAddress 192.168.1.2' }, '100.101.1.2')
  ok(listen.ok && listen.plan.listenWarning, 'sshd 只监听别的地址时提示，不改它的配置')

  // 8. 提权脚本
  ok(S.psq("C:\\Users\\O'Neil") === "'C:\\Users\\O''Neil'", 'PowerShell 字面量转义单引号')
  let threw = false
  try { S.psq('a\nb') } catch { threw = true }
  ok(threw, '带换行的值拒绝拼进脚本')
  const files = { progressFile: 'C:\\d\\p.txt', resultFile: 'C:\\d\\r.json' }
  const setupFresh = S.windowsSetupScript({ plan: fresh.plan, host: '100.101.1.2', line, tag: `inkstone-${DEVICE}`, ...files })
  ok(setupFresh.includes('IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)') && setupFresh.includes("'not_elevated'"), '提权脚本先确认真的拿到了管理员权限（UAC 关闭时会以普通权限运行）')
  ok(setupFresh.includes('Add-WindowsCapability') && setupFresh.includes("Step 'install-msi'") && setupFresh.includes('Get-AuthenticodeSignature') && setupFresh.includes('O=Microsoft Corporation'), '没有 sshd 时先装系统可选功能，失败再用校验过微软签名的安装包')
  ok(setupFresh.includes("Join-Path $env:ProgramData ('Inkstone-ssh-'") && setupFresh.includes("/inheritance:r"), '安装包下载到只有管理员能写的目录')
  ok(setupFresh.includes('Disable-NetFirewallRule') && setupFresh.includes('-LocalPort 22 -LocalAddress \'100.101.1.2\' -RemoteAddress \'100.64.0.0/10\''), '新装的 sshd 自带的放行规则关掉，只留收紧过的砚规则')
  ok(setupFresh.includes(`$lines += '${line.replace(/'/g, "''")}'`) && setupFresh.includes('administrators_authorized_keys'), '管理员授权文件在提权脚本里写')
  const setupExisting = S.windowsSetupScript({ plan: existing.plan, host: '100.101.1.2', line, tag: `inkstone-${DEVICE}`, ...files })
  ok(!setupExisting.includes('Add-WindowsCapability') && !setupExisting.includes('msiexec') && setupExisting.includes('-LocalPort 2222'), '已有 sshd 不重装，防火墙按它的端口')
  ok(!setupExisting.includes('$lines +=') && !setupExisting.includes('sshd_config'), '用户授权文件不在提权脚本里写，也不碰 sshd_config')
  const lanScript = S.windowsSetupScript({ plan: S.planWindowsSsh(base, '192.168.7.9').plan, host: '192.168.7.9', line, tag: `inkstone-${DEVICE}`, ...files })
  ok(lanScript.includes("-RemoteAddress 'LocalSubnet'"), '局域网的来源限定本地子网')
  const tunnelPlan = S.planWindowsSsh(base, '127.0.0.1')
  ok(tunnelPlan.ok, '只开中转时也能一键配置')
  const tunnelScript = S.windowsSetupScript({ plan: tunnelPlan.plan, host: '127.0.0.1', line: tunnelLine, tag: `inkstone-${DEVICE}`, ...files })
  ok(!tunnelScript.includes('New-NetFirewallRule') && tunnelScript.includes('Disable-NetFirewallRule'), '只开中转时不新建放行规则，新装 sshd 自带的放行规则照样关掉')
  const cleanLast = S.windowsCleanupScript({ tag: `inkstone-${DEVICE}`, keyFiles: ['C:\\ProgramData\\ssh\\administrators_authorized_keys'], last: true, stopService: true, inspectFiles: ['C:\\Users\\yu\\.ssh\\authorized_keys'], ...files })
  ok(cleanLast.includes(S.windowsRemoveKeyBlock(tag)) && cleanLast.includes('Remove-NetFirewallRule') && cleanLast.includes('Stop-Service'), '收回最后一台：删那一行、删防火墙规则、砚装的 sshd 没人用就停')
  ok(!cleanLast.includes('icacls') && cleanLast.indexOf('$r.keyRemoved = $true') > cleanLast.indexOf('WriteAllText') && cleanLast.indexOf('$r.keyRemoved = $true') < cleanLast.indexOf("Step 'firewall'"), '清理不改 ACL，先确认撤销再收尾')
  ok(cleanLast.includes("-notlike '*inkstone-device-*'") && cleanLast.includes("'other-keys'"), '还有别的钥匙时不停 sshd')
  const cleanForeign = S.windowsCleanupScript({ tag: `inkstone-${DEVICE}`, keyFiles: [], last: true, stopService: false, inspectFiles: [], ...files })
  ok(!cleanForeign.includes('Stop-Service') && cleanForeign.includes('Remove-NetFirewallRule'), '不是砚装的 sshd、又没记下原状态时不动服务')
  const cleanRestore = S.windowsCleanupScript({ tag: `inkstone-${DEVICE}`, keyFiles: [], last: true, stopService: false, restoreService: { startType: 'Manual', running: false }, inspectFiles: [], ...files })
  ok(cleanRestore.includes("if ($svc.Status -ne 'Stopped') { Stop-Service") && cleanRestore.includes("if ($svc.StartType -ne 'Manual')") && cleanRestore.includes('config sshd start= demand') && cleanRestore.includes('$r.restored = $true'), '原来停着、手动启动的 sshd：只在状态不符时停服务、改启动类型')
  const cleanKeepRunning = S.windowsCleanupScript({ tag: `inkstone-${DEVICE}`, keyFiles: [], last: true, stopService: false, restoreService: { startType: 'Automatic', running: true }, inspectFiles: [], ...files })
  ok(!cleanKeepRunning.includes('Stop-Service') && cleanKeepRunning.includes("if ($svc.StartType -ne 'Automatic')") && cleanKeepRunning.includes('$LASTEXITCODE -ne 0'), '原来就在跑的 sshd 不停，启动方式相同不写，修改失败不报成功')
  ok(!S.windowsCleanupScript({ tag: `inkstone-${DEVICE}`, keyFiles: [], last: false, stopService: false, restoreService: { startType: 'Manual', running: false }, inspectFiles: [], ...files }).includes("Step 'service'"), '还有别的设备开着时不恢复服务')
  ok(S.serviceBeforeOf({ previousStartType: 'Manual', wasRunning: false })?.startType === 'Manual' && S.serviceBeforeOf({ previousStartType: 'Boot', wasRunning: false }) === null && S.serviceBeforeOf({ previousStartType: 'Manual' }) === null, '只认得出的启动方式才恢复')
  const cleanOne = S.windowsCleanupScript({ tag: `inkstone-${DEVICE}`, keyFiles: ['C:\\ProgramData\\ssh\\administrators_authorized_keys'], last: false, stopService: true, inspectFiles: [], ...files })
  ok(!cleanOne.includes('Remove-NetFirewallRule') && !cleanOne.includes('Stop-Service'), '还有别的设备开着时只删这一行')
  const boot = S.elevatedBootstrap('C:\\d\\run.ps1', 'ab'.repeat(32))
  ok(boot.includes(`'${'AB'.repeat(32)}'`) && boot.includes('exit 97') && boot.length < 600, '提权命令行只带短引导，核对脚本哈希后从内存执行')

  // 9. 一键配置流程（假的提权和检测）
  await withTestDir('inkstone-ssh-revoke-', async (dir) => {
    const file = join(dir, 'remote-ssh-state.json')
    await writeFile(file, JSON.stringify({
      version: 1, devices: { [DEVICE]: { keyFile: join(dir, 'fixture'), elevated: true } }
    }))
    let cleaned = false
    const setup = new S.RemoteSshProvisioner({
      dir, platform: 'win32', detect: async () => base,
      runElevated: async () => {
        cleaned = true
        return { exitCode: 0, result: { ok: true, keyRemoved: true } }
      }
    })
    const { default: io } = await import('node:fs/promises')
    const { syncBuiltinESMExports } = await import('node:module')
    const original = io.readFile
    let injected = false
    io.readFile = async (candidate, ...args) => {
      if (!injected && candidate === file) {
        injected = true
        throw Object.assign(new Error('synthetic EPERM'), { code: 'EPERM' })
      }
      return original(candidate, ...args)
    }
    syncBuiltinESMExports()
    try {
      await setup.status().catch(() => undefined)
    } finally {
      io.readFile = original
      syncBuiltinESMExports()
    }
    const job = await setup.disable({ deviceId: DEVICE })
    ok(injected && cleaned && job?.keyRemoved, '状态页首次读错后，撤销仍须清理已登记的 SSH 授权', JSON.stringify({ injected, cleaned, job: job?.phase ?? null }))
  })

  await withTestDir('inkstone-ssh-provision-', async (dir) => {
    const calls = []
    const userKeys = []
    let detected = base
    let outcome = { exitCode: 0, result: { ok: true, installed: true, keyWritten: true, step: 'firewall' } }
    const make = (platform = 'win32') => new S.RemoteSshProvisioner({
      dir,
      platform,
      detect: async () => detected,
      runElevated: async (script, _work, onProgress) => { calls.push(script); onProgress('install'); return outcome },
      editUserKey: async (file, tag, l) => { userKeys.push({ file, tag, line: l }) }
    })
    let p = make()
    const job = await p.enable({ deviceId: DEVICE, publicKey: key, host: '100.101.1.2' })
    let st = await p.status()
    ok(job.phase === 'done' && calls.length === 1 && st.provisioned.includes(DEVICE) && st.installedByInkstone && st.auto, '打开：一次提权装好、记下砚装了 sshd')
    p = make()
    st = await p.status()
    ok(st.provisioned.includes(DEVICE) && st.installedByInkstone && st.jobs.length === 0, '重启后仍记得写过授权、sshd 是砚装的')
    outcome = { exitCode: 0, result: { ok: true, stopped: true } }
    const off = await p.disable({ deviceId: DEVICE })
    ok(off.phase === 'done' && calls.length === 2 && calls[1].includes('Stop-Service') && calls[1].includes('Remove-NetFirewallRule'), '关掉最后一台：一次提权清理并停掉砚装的 sshd')
    st = await p.status()
    ok(!st.provisioned.includes(DEVICE) && !st.installedByInkstone, '清理后状态归零')
    ok((await p.disable({ deviceId: DEVICE })) === null && calls.length === 2, '没写过授权的设备关掉时不弹管理员确认')

    await withTestDir('inkstone-ssh-race-', async (raceDir) => {
      let release
      const gate = new Promise((resolve) => { release = resolve })
      const raceCalls = []
      const racing = new S.RemoteSshProvisioner({
        dir: raceDir,
        platform: 'win32',
        detect: async () => detected,
        runElevated: async (script) => {
          raceCalls.push(script)
          if (raceCalls.length === 1) await gate
          return { exitCode: 0, result: raceCalls.length === 1 ? { ok: true, keyWritten: true } : { ok: true } }
        },
        editUserKey: async () => undefined
      })
      const enabling = racing.enable({ deviceId: DEVICE, publicKey: key, host: '100.101.1.2' })
      await new Promise((resolve) => setTimeout(resolve, 50))
      const disabling = racing.disable({ deviceId: DEVICE })
      release()
      await enabling
      const raced = await disabling
      ok(raced !== null && raced.action === 'disable' && !(await racing.status()).provisioned.includes(DEVICE), '配置进行中吊销：授权写入后随即被清掉')
    })

    await withTestDir('inkstone-ssh-reset-', async (resetDir) => {
      const elevated = []
      const access = new S.RemoteAccess(resetDir, {}, () => undefined, {
        staticDir: resetDir,
        ssh: {
          platform: 'win32',
          detect: async () => detected,
          runElevated: async (script) => { elevated.push(script); return { exitCode: 0, result: { ok: true, keyWritten: true } } },
          editUserKey: async () => undefined
        }
      })
      const paired = await access.devices.pair(access.devices.startPairing().code, '电脑 A')
      await access.sshSetup.enable({ deviceId: paired.device.id, publicKey: key, host: '100.101.1.2' })
      ok((await access.sshSetup.status()).provisioned.includes(paired.device.id), '重置前设备写过 SSH 授权')
      await access.resetIdentity()
      await access.sshSetup.idle()
      ok(!(await access.sshSetup.status()).provisioned.includes(paired.device.id) && elevated.length === 2, '重置身份会清掉所有设备的 SSH 授权')
    })

    outcome = { exitCode: 1_001_223, result: null }
    const declined = await p.enable({ deviceId: DEVICE, publicKey: key, host: '100.101.1.2' })
    ok(declined.phase === 'failed' && declined.reason === 'declined' && !(await p.status()).provisioned.length, '用户在 UAC 里点「否」：什么都不改')
    outcome = { exitCode: 5, result: { ok: false, error: 'not_elevated' } }
    ok((await p.enable({ deviceId: DEVICE, publicKey: key, host: '100.101.1.2' })).reason === 'not-elevated', 'UAC 关着又不是管理员：报拿不到管理员权限')
    outcome = { exitCode: 0, result: { ok: false, step: 'install-msi', capabilityError: '0x800f0954', error: 'No OpenSSH installer found' } }
    const failedInstall = await p.enable({ deviceId: DEVICE, publicKey: key, host: '100.101.1.2' })
    ok(failedInstall.reason === 'install-failed' && failedInstall.error.includes('0x800f0954'), '可选功能和安装包都装不上：带上错误码')

    detected = { ...base, isAdmin: false, service: running, configText: stock }
    outcome = { exitCode: 0, result: { ok: true } }
    const before = calls.length
    const std = await p.enable({ deviceId: DEVICE, publicKey: key, host: '100.101.1.2' })
    ok(std.phase === 'done' && calls.length === before + 1 && userKeys.at(-1)?.line === line && userKeys.at(-1)?.file === 'C:\\Users\\yu\\.ssh\\authorized_keys', '普通账户：提权只设服务和防火墙，钥匙由砚以当前用户写')
    const other = 'device-0123abcd-4567-89ab-cdef-0123456789ac'
    await p.enable({ deviceId: other, publicKey: key, host: '100.101.1.2' })
    const n = calls.length
    await p.disable({ deviceId: DEVICE })
    ok(calls.length === n && userKeys.at(-1)?.line === null, '还有别的设备开着时，删自己授权文件里那一行不用提权')
    outcome = { exitCode: 0, result: { ok: true, keptService: 'other-keys' } }
    const lastOff = await p.disable({ deviceId: other })
    ok(calls.length === n + 1 && !calls.at(-1).includes('Stop-Service') && lastOff.phase === 'done', '不是砚装的 sshd：最后一台收回时只删防火墙规则')

    // 原来就有、停着的 sshd：第一次打开记下原状态，第二台打开时不覆盖，最后一台收回时恢复
    detected = { ...base, service: running, configText: stock }
    outcome = { exitCode: 0, result: { ok: true, keyWritten: true, previousStartType: 'Manual', wasRunning: false } }
    await p.enable({ deviceId: DEVICE, publicKey: key, host: '100.101.1.2' })
    outcome = { exitCode: 0, result: { ok: true, keyWritten: true, previousStartType: 'Automatic', wasRunning: true } }
    await p.enable({ deviceId: other, publicKey: key, host: '100.101.1.2' })
    const saved = JSON.parse(await readFile(join(dir, 'remote-ssh-state.json'), 'utf8'))
    ok(saved.serviceBefore?.startType === 'Manual' && saved.serviceBefore.running === false, '只记第一次打开前的 sshd 状态', saved.serviceBefore)
    outcome = { exitCode: 0, result: { ok: true } }
    await p.disable({ deviceId: DEVICE })
    ok(!calls.at(-1).includes("Step 'service'"), '还剩一台时不恢复')
    outcome = { exitCode: 0, result: { ok: false, step: 'key', error: 'access denied' } }
    const keyFailure = await p.disable({ deviceId: other })
    ok(keyFailure.phase === 'failed' && !keyFailure.keyRemoved, '读授权文件失败不能误报已删除')
    outcome = { exitCode: 0, result: { ok: false, step: 'service', keyRemoved: true, error: 'access denied' } }
    const partial = await p.disable({ deviceId: other })
    ok(partial.phase === 'failed' && partial.keyRemoved && partial.step === 'service' && partial.error === 'access denied', '服务恢复被拒时单独报告授权已删除，保留失败原因')
    outcome = { exitCode: 0, result: { ok: true, restored: true } }
    await make().disable({ deviceId: other })
    ok(calls.at(-1).includes('config sshd start= demand') && calls.at(-1).includes('Stop-Service'), '重启后可重试收尾：按记下的原状态恢复')
    ok(!JSON.parse(await readFile(join(dir, 'remote-ssh-state.json'), 'utf8')).serviceBefore, '恢复后清掉记录')

    detected = { ...base, service: { ...running, path: 'C:\\Program Files\\Git\\usr\\bin\\sshd.exe' } }
    const m = calls.length
    const foreign = await p.enable({ deviceId: DEVICE, publicKey: key, host: '100.101.1.2' })
    ok(foreign.reason === 'foreign-sshd' && calls.length === m, 'Git 的 sshd：不提权，交给手动命令')
    const mac = await make('darwin').enable({ deviceId: DEVICE, publicKey: key, host: '100.101.1.2' })
    ok(mac.reason === 'unsupported' && calls.length === m, '非 Windows 不一键配置')
  })

  // 10. 在临时文件上执行纯文本删除片段；含提权或系统操作的脚本只解析，不运行。
  if (process.platform === 'win32') {
    await withTestDir('inkstone-ssh-ps-', async (dir) => {
      const fixture = join(dir, 'fixture.txt')
      const cleanFixture = () => execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
        `& { $ErrorActionPreference = 'Stop'; $f = ${S.psq(fixture)}; ${S.windowsRemoveKeyBlock(tag)} }`], { encoding: 'utf8' })
      await writeFile(fixture, `${line}\r\n${unrelated}${line}`)
      cleanFixture()
      ok(await readFile(fixture, 'utf8') === unrelated, 'PowerShell 清理只移除完整设备标记对应的行')
      await writeFile(fixture, line)
      cleanFixture()
      ok((await stat(fixture)).size === 0, 'PowerShell 删除最后一行后文件为空')
      const scripts = { remove: win.remove, setupFresh, setupExisting, lanScript, cleanLast, cleanForeign, cleanRestore, cleanKeepRunning, cleanOne, boot, client: S.windowsClientInstallScript('C:\\d\\p.txt', 'C:\\d\\r.json') }
      for (const [name, text] of Object.entries(scripts)) {
        const file = join(dir, `${name}.ps1`)
        await writeFile(file, text, 'utf8')
        const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}', [ref]$null, [ref]$e); @($e).Count`], { encoding: 'utf8' }).trim()
        ok(out === '0', `PowerShell 能解析提权脚本 ${name}`, out)
      }
    })
  }
})

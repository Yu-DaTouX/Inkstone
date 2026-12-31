import './lib/test-isolate.mjs'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { importTestFile } from './lib/test-bundle.mjs'

// 经砚 SSH 别名在另一台电脑上跑的命令：引号里的远端命令按本机规则判断，危险的照常问；@ 过的别名只免去「看不到内容」的询问
let total = 0
const failures = []
const ok = (cond, name) => {
  total += 1
  if (!cond) {
    failures.push(name)
    console.log(`✗ ${name}`)
  }
}

const requests = []
const prefs = { mode: 'danger', outsideWrites: true, allowRoots: [], sshAllowed: [], sshHosts: [] }
let prefsDown = false
const server = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    let payload = {}
    try { payload = JSON.parse(body) } catch {}
    res.writeHead(200, { 'content-type': 'application/json' })
    if (prefsDown && payload?.command === 'danger.prefs') return res.end('{}')
    if (payload?.command === 'danger.prefs') return res.end(JSON.stringify({ ok: true, summary: { kind: 'danger-prefs', ...prefs } }))
    requests.push(payload)
    res.end(JSON.stringify({ ok: true, summary: { kind: 'danger-confirm', allowed: true, decision: 'allow' } }))
  })
})
await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
const dataDir = await mkdtemp(join(tmpdir(), 'yan-ssh-guard-'))
Object.assign(process.env, {
  YAN_CLI_URL: `http://127.0.0.1:${server.address().port}`,
  YAN_CLI_TOKEN: 'test-token',
  YAN_SESSION_ID: 'test-session',
  YAN_PROJECT_ID: 'test-project',
  YAN_DATA_DIR: dataDir
})
delete process.env.YAN_DANGER_GUARD

try {
  const mod = await import(pathToFileURL(resolve('resources/pi-extensions/danger-guard.js')).href)
  let handler
  mod.default({ on: (event, fn) => { if (event === 'tool_call') handler = fn }, getAllTools: () => [] })
  const call = async (command, tool = 'bash') => {
    const before = requests.length
    const result = await handler({ toolName: tool, toolCallId: 'call-1', input: { command } }, { cwd: 'C:/proj' })
    return { result, request: requests.length > before ? requests[requests.length - 1] : undefined }
  }
  const cfg = 'C:/Users/u/AppData/Roaming/Inkstone/remote-control/ssh/config'
  const ssh = (remote, extra = '') => `ssh -F "${cfg}"${extra} inkstone-pc ${remote}`

  let hit = await call(ssh('"uname -a && df -h"'))
  ok(!hit.request && hit.result === undefined, '普通远端命令不问')

  hit = await call(ssh('"rm -rf ~/project"'))
  ok(hit.request?.params?.reasons?.includes('在 inkstone-pc 上：递归删除项目之外的目录：~/project'), '远端危险命令在控制端问，理由写明是哪台电脑')
  ok(hit.request?.params?.detail === ssh('"rm -rf ~/project"'), '审批卡片展示整条 ssh 命令')

  hit = await call(ssh('"rm -rf build"'))
  ok(!hit.request, '远端家目录里的相对路径按项目内看待')

  hit = await call(ssh("'rm -rf ~'"))
  ok(hit.request?.params?.critical === true, '删远端家目录按致命操作问，不交给模型自审')

  hit = await call(ssh('"shutdown -h now"', ' -l root'))
  ok(hit.request?.params?.reasons?.includes('在 inkstone-pc 上：关机或重启'), '带账号参数也能找到别名和远端命令')

  hit = await call(ssh('"Remove-Item -Recurse -Force C:\\Users\\a\\proj"'), 'powershell')
  ok(hit.request?.params?.reasons?.some((r) => r.startsWith('在 inkstone-pc 上：递归删除')), '远端 PowerShell 命令也判断')

  for (const command of [ssh(''), `${ssh('bash')} <<'EOF'\nuname\nEOF`, `cat x.sh | ${ssh('bash -s')}`]) {
    hit = await call(command)
    ok(hit.request?.params?.reasons?.some((r) => r.includes('看不到')), `看不到远端内容时要问：${command.split('\n')[0].slice(-24)}`)
  }

  hit = await call(`ssh other-host "rm -rf ~/project"`)
  ok(!hit.request, '不是砚别名的 ssh 不在这里判断')

  prefs.sshAllowed = ['inkstone-pc']
  hit = await call(ssh('"rm -rf ~/project"'))
  ok(hit.request?.params?.reasons?.includes('在 inkstone-pc 上：递归删除项目之外的目录：~/project'), '本会话 @ 过的别名：危险远端命令照常问')
  hit = await call(ssh("'rm -rf ~'"))
  ok(hit.request?.params?.critical === true, '本会话 @ 过的别名：致命远端命令仍要人批准')
  for (const command of [ssh(''), `cat x.sh | ${ssh('bash -s')}`]) {
    hit = await call(command)
    ok(!hit.request, `本会话 @ 过的别名：看不到内容的不再问：${command.slice(-20)}`)
  }
  hit = await call(`${ssh('"uname"')} && rm -rf ~/elsewhere`)
  ok(hit.request?.params?.reasons?.includes('递归删除项目之外的目录：~/elsewhere'), '@ 只管远端命令，本机部分照常判断')
  hit = await call(ssh('uname', ' -o ProxyCommand="calc"'))
  ok(hit.request?.params?.reasons?.some((r) => r.includes('ProxyCommand')), '会在本机另外执行命令的 ssh 参数，@ 过也要问')
  hit = await call(`ssh -F "${cfg}" inkstone-other`)
  ok(hit.request?.params?.reasons?.some((r) => r.includes('inkstone-other') && r.includes('看不到')), '@ 只管那一个别名')
  prefs.sshAllowed = []

  prefs.mode = 'all'
  hit = await call(ssh('"rm -rf ~/project"'))
  ok(hit.request && !hit.request.params.critical, '第二档：远端确定危险的命令要问')
  hit = await call(ssh('"eval \$x"'))
  ok(!hit.request, '第二档：远端看不懂的命令不问')
  hit = await call(ssh("'rm -rf ~'"))
  ok(hit.request?.params?.critical === true, '第二档：远端致命操作仍要人批准')
  prefs.mode = 'danger'

  prefs.sshAllowed = ['not-an-alias', 'inkstone-pc']
  hit = await call(ssh(''))
  ok(!hit.request, '宿主给的别名逐个校验格式，合法的照常生效')
  prefs.sshAllowed = []

  // 设置里添加的 Linux 主机：和配对电脑同一套规则
  prefs.sshHosts = ['devbox', 'web-1.example.com']
  const wipe = '在 devbox 上：删除关键位置（盘根或文件系统根）：/'
  for (const command of [
    'ssh devbox "rm -rf /"', 'ssh root@devbox rm -rf /', 'ssh DevBox "rm -rf /"', 'ssh -o BatchMode=yes -p 22 devbox "rm -rf /"',
    'ssh devbox -t "rm -rf /"', 'ssh devbox -p 22 -- "rm -rf /"', 'timeout 9 ssh devbox "rm -rf /"',
    'out=$(ssh devbox "rm -rf /")', 'echo "$(ssh devbox \'rm -rf /\')"', `bash -c "ssh devbox 'rm -rf /'"`, 'for i in 1 2; do ssh devbox "rm -rf /"; done'
  ]) {
    hit = await call(command)
    ok(hit.request?.params?.critical === true && hit.request.params.reasons.includes(wipe), `Linux 主机：致命命令要人批准：${command}`)
  }
  hit = await call('ssh devbox "rm -rf /"', 'powershell')
  ok(hit.request?.params?.critical === true, 'Linux 主机：从本机 PowerShell 里跑的 ssh 也判断')
  hit = await call('ssh deploy@web-1.example.com "sudo reboot"')
  ok(hit.request?.params?.reasons?.includes('在 web-1.example.com 上：关机或重启'), '带点和短横线的主机名也认得')
  hit = await call('H=devbox; ssh $H "rm -rf /"')
  ok(hit.request?.params?.critical === true && hit.request.params.reasons.some((r) => r.startsWith('在 远程主机 上：')), '主机名写成变量时照样判断看得见的远端命令')
  hit = await call('ssh devbox "cd /srv/app && rm -rf data"')
  ok(hit.request?.params?.reasons?.includes('在 devbox 上：递归删除项目之外的目录：/srv/app/data'), '远端先 cd 再删相对路径，按删的真实位置判断')
  hit = await call('ssh devbox "cd ~/app && rm -rf data"')
  ok(hit.request?.params?.reasons?.includes('在 devbox 上：递归删除项目之外的目录：~/app/data'), '理由里的家目录写 ~，不写成本机路径')
  for (const remote of ['uname -a && df -h', 'cd /srv/app && git pull && npm ci', 'sudo systemctl restart nginx', 'tail -n 50 /var/log/syslog | grep err', 'echo hi > /srv/a', 'rm -rf build']) {
    hit = await call(`ssh devbox "${remote}"`)
    ok(!hit.request && hit.result === undefined, `Linux 主机：普通命令不问：${remote}`)
  }
  for (const command of ['ssh devbox', 'cat x.sh | ssh devbox bash -s']) {
    hit = await call(command)
    ok(hit.request?.params?.reasons?.some((r) => r.includes('看不到')), `Linux 主机：看不到远端内容时要问：${command}`)
    prefs.sshAllowed = ['devbox']
    hit = await call(command)
    ok(!hit.request, `Linux 主机：@ 过之后不再问：${command}`)
    prefs.sshAllowed = []
  }
  prefs.sshAllowed = ['devbox', 'inkstone-pc']
  for (const command of ['cat a | ssh devbox "cat > b; rm -rf /"', 'ssh devbox "rm -rf /" < /dev/null', `cat a | ${ssh('"rm -rf /"')}`]) {
    hit = await call(command)
    ok(hit.request?.params?.critical === true, `@ 过之后，带管道或重定向的远端命令里看得见的危险照常问：${command.slice(0, 40)}`)
  }
  prefs.sshAllowed = []
  hit = await call('ssh other-host "rm -rf /"')
  ok(!hit.request, '没有添加的主机不在这里判断')
  prefs.mode = 'all'
  hit = await call('ssh devbox "rm -rf /srv/app"')
  ok(hit.request && !hit.request.params.critical, '第二档：Linux 主机上确定危险的命令要问')
  prefs.mode = 'open'
  hit = await call('ssh devbox "rm -rf /"')
  ok(!hit.request, '全部放开：不问')
  prefs.mode = 'danger'
  for (const [down, hosts, name] of [[false, null, '宿主读不出名单'], [true, [], '宿主没有应答']]) {
    prefsDown = down
    prefs.sshHosts = hosts
    hit = await call('ssh other-host "rm -rf /"')
    ok(hit.request?.params?.critical === true, `${name}时，每个 ssh 目标都按远端命令判断`)
    hit = await call('ssh other-host')
    ok(!hit.request, `${name}时，不知道是哪台的交互登录不问`)
  }
  prefsDown = false
  prefs.sshHosts = []

  const { guardedSshHosts, setRemoteController } = await importTestFile('src/main/remote-targets.ts', join(dataDir, 'remote-targets.mjs'))
  ok((await guardedSshHosts())?.length === 0, '远程连接还没就绪时没有 Linux 主机')
  setRemoteController({ list: async () => [{ id: 'a', computerName: 'PC', ssh: { alias: 'inkstone-pc' } }, { id: 'ssh:1', computerName: 'DevBox', linuxHost: 'DevBox', ssh: null }] })
  ok(JSON.stringify(await guardedSshHosts()) === '["devbox"]', '只把 Linux 主机交给守卫，统一小写')
  setRemoteController({ list: async () => { throw new Error('EPERM') } })
  ok(await guardedSshHosts() === null, '名单读不出来时给 null')

  const { mentionedSshAliases } = await importTestFile('src/shared/computer-mention.ts', join(dataDir, 'computer-mention.mjs'))
  ok(JSON.stringify(mentionedSshAliases('看看 @inkstone-pc 和 @Inkstone-Lab-2 的磁盘')) === '["inkstone-pc","inkstone-lab-2"]', '消息里 @ 的别名都认出来并转小写')
  ok(mentionedSshAliases('mail a@inkstone-pc.com / x/@inkstone-pc').length === 0, '邮箱、路径里的 @ 不算')
  ok(JSON.stringify(mentionedSshAliases('在 @ssh:DevBox /srv/app 看日志，再看 @ssh:web-1.example.com')) === '["devbox","web-1.example.com"]', '@ssh: 选的 Linux 主机也认出来')
  ok(mentionedSshAliases('git@ssh:devbox x/@ssh:devbox @ssh: devbox').length === 0, '地址、路径里的 @ssh: 不算')
  ok(JSON.stringify(mentionedSshAliases('@inkstone-pc，再 @inkstone-pc')) === '["inkstone-pc"]', '重复 @ 只记一次')
} finally {
  await new Promise((ready) => server.close(ready))
  await rm(dataDir, { recursive: true, force: true })
}
console.log(`${total} 项，${failures.length} 项失败`)
if (failures.length > 0) for (const name of failures) console.log(`  - ${name}`)
process.exit(failures.length ? 1 : 0)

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
const prefs = { mode: 'danger', outsideWrites: true, allowRoots: [], sshAllowed: [] }
const server = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    let payload = {}
    try { payload = JSON.parse(body) } catch {}
    res.writeHead(200, { 'content-type': 'application/json' })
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

  const { mentionedSshAliases } = await importTestFile('src/shared/computer-mention.ts', join(dataDir, 'computer-mention.mjs'))
  ok(JSON.stringify(mentionedSshAliases('看看 @inkstone-pc 和 @Inkstone-Lab-2 的磁盘')) === '["inkstone-pc","inkstone-lab-2"]', '消息里 @ 的别名都认出来并转小写')
  ok(mentionedSshAliases('mail a@inkstone-pc.com / x/@inkstone-pc').length === 0, '邮箱、路径里的 @ 不算')
  ok(JSON.stringify(mentionedSshAliases('@inkstone-pc，再 @inkstone-pc')) === '["inkstone-pc"]', '重复 @ 只记一次')
} finally {
  await new Promise((ready) => server.close(ready))
  await rm(dataDir, { recursive: true, force: true })
}
console.log(`${total} 项，${failures.length} 项失败`)
if (failures.length > 0) for (const name of failures) console.log(`  - ${name}`)
process.exit(failures.length ? 1 : 0)

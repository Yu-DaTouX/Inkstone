import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { runSuite } from './lib/test-suite.mjs'
import { reportSkip } from './lib/test-skip.mjs'

// Linux 主机的远端程序：只把 ssh 这一层换成本机 /bin/sh，其余（引导、Python、Bash）都真跑
const root = process.env.YAN_DATA_DIR
assert.match(root, /inkstone-test-/)

await runSuite(import.meta.url, async (ok, compile) => {
  const home = join(root, 'home')
  const app = join(home, 'app')
  const tools = join(home, 'tools')
  for (const dir of [home, app, tools]) await mkdir(dir)
  const S = await compile('src/main/linux-host.ts', {
    packages: 'external',
    plugins: [{
      name: 'ssh',
      setup(b) {
        b.onResolve({ filter: /^node:child_process$/ }, args => args.importer.endsWith('linux-host.ts') ? { path: 'ssh', namespace: 'ssh' } : undefined)
        b.onLoad({ filter: /.*/, namespace: 'ssh' }, () => ({ contents: 'export const spawn = (...args) => globalThis.simulateSSH(...args)' }))
      }
    }]
  })

  for (const [text, want] of [
    ['No ED25519 host key is known for devbox and you have requested strict checking.\r\nHost key verification failed.', /核对指纹/],
    ['@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.', /不一样/],
    ['dev@devbox: Permission denied (publickey).', /密钥/],
    ['ssh: Could not resolve hostname devbox: Name or service not known', /Host 别名/],
    ['ssh: connect to host 10.0.0.1 port 22: Connection refused', /拒绝了连接/],
    ['ssh: connect to host 10.0.0.1 port 22: Connection timed out', /没有响应/],
    ['inkstone: python3 not found', /Python 3/],
    ['something new', /失败.*something new/]
  ]) assert.match(S.explainSshFailure('devbox', text), want)
  ok(true, 'ssh 的常见报错都换成能照做的说明，公钥变化不会被当成首次连接')
  await assert.rejects(S.inspectLinuxHost('-oProxyCommand=x'), /Invalid remote host/)

  if (process.platform !== 'linux') return reportSkip('远端程序只在 Linux 上跑')

  let rc = '', path = process.env.PATH
  const attempts = []
  globalThis.simulateSSH = (exe, args, options) => {
    attempts.push(args)
    assert.equal(args.at(-2), 'devbox')
    for (const flag of ['StrictHostKeyChecking=yes', 'BatchMode=yes', 'ForwardAgent=no']) assert.ok(args.includes(flag))
    // 和真 ssh 一样：杀掉这一层，远端程序只会看到标准输入断开
    return spawn('/bin/sh', ['-c', '/bin/cat | /bin/sh -c "$0"', rc + args.at(-1)], { ...options, env: { HOME: home, PATH: path } })
  }
  const run = (op, dir = app) => S.runLinuxOperation('devbox', dir, op)
  const bash = (command, timeout = 20, dir) => run({ tool: 'bash', command, timeout }, dir)

  await symlink(app, join(home, 'current'))
  const info = await S.inspectLinuxHost('devbox', '~/current')
  ok(info.root === app && info.bash && info.user && info.system, '~ 和软链接目录换成真实路径', JSON.stringify(info))
  await assert.rejects(S.inspectLinuxHost('devbox', '~/none'), /没有这个目录/)
  await assert.rejects(S.inspectLinuxHost('devbox', '~/app/a.txt'), /没有这个目录|打不开/)
  await assert.rejects(bash('pwd', 5, join(home, 'none')), /Directory not found/)
  await assert.rejects(bash('pwd', 5, join(home, 'current')), /symbolic link/)
  ok(true, '目录不存在或绑定后被换成软链接时说明原因，不当成命令失败')

  rc = 'echo 欢迎; echo 登录提示 >&2; '
  await run({ tool: 'write', path: '网站/index.html', content: '你好\r\n' })
  const read = await run({ tool: 'read', path: '网站/index.html' })
  ok(Buffer.from(read.base64, 'base64').toString() === '你好\r\n', '登录脚本有输出时照常读写，中文和 CRLF 不变')
  ok((await stat(join(app, '网站/index.html'))).mode & 0o044, '新文件按远端 umask 建，别的账号能读')
  const quiet = await bash('pwd')
  ok(quiet.output === app + '\n' && quiet.exitCode === 0, '登录脚本的输出不混进命令结果', JSON.stringify(quiet))
  rc = ''
  await assert.rejects(run({ tool: 'read', path: 'none.txt' }), /^Error: File not found: none\.txt$/)

  const failed = await bash('echo 出错 >&2; exit 255')
  ok(failed.exitCode === 255 && failed.output === '出错\n', '命令自己退出 255 不当成断线')
  const big = await bash('head -c 5000000 /dev/zero | tr "\\0" x; echo 结尾')
  ok(big.output.endsWith('结尾\n') && big.omitted > 4_900_000, '输出超过 3 MB 时保留结尾', String(big.omitted))

  const pid = async name => Number(await readFile(join(app, name), 'utf8'))
  const alive = id => { try { process.kill(id, 0); return true } catch { return false } }
  const gone = async id => { for (let i = 0; i < 40 && alive(id); i++) await sleep(100); return !alive(id) }
  const late = await bash('echo 先输出; sleep 60 & echo $! > late.pid; wait', 1)
  ok(late.timedOut && late.output === '先输出\n' && await gone(await pid('late.pid')), '超时保留已有输出，并结束远端整组进程')
  const stop = new AbortController()
  const stopped = S.runLinuxOperation('devbox', app, { tool: 'bash', command: 'sleep 60 & echo $! > stop.pid; wait', timeout: 30 }, stop.signal)
  setTimeout(() => stop.abort(), 1200)
  await assert.rejects(stopped, { name: 'AbortError' })
  ok(await gone(await pid('stop.pid')), '停止后远端命令不再继续跑')
  const began = Date.now()
  const job = await bash('sleep 30 & echo $! > job.pid; echo 已启动')
  const id = await pid('job.pid')
  ok(job.output === '已启动\n' && Date.now() - began < 5000 && alive(id), '后台任务不占住工具调用，也不随之结束')
  process.kill(id)

  await writeFile(join(tools, 'only-login'), '#!/bin/sh\necho 找到了\n')
  await chmod(join(tools, 'only-login'), 0o755)
  await writeFile(join(home, '.bash_profile'), `echo 噪声\nexport PATH="${tools}:$PATH"\n`)
  await writeFile(join(home, '.zprofile'), `export PATH="${tools}:$PATH"\n`)
  await writeFile(join(home, '.profile'), `export PATH="${tools}:$PATH"\n`)
  const login = await S.inspectLinuxHost('devbox')
  ok(login.path?.startsWith(tools + ':'), 'PATH 取自账号的登录环境', String(login.path))
  ok((await bash('only-login')).output === '找到了\n', '登录环境里才有的命令能直接用')

  path = join(root, 'empty-bin')
  await mkdir(path)
  await assert.rejects(S.inspectLinuxHost('devbox'), /没有 Python 3/)
  ok(attempts.every(args => !args.at(-1).includes(app)), '路径和命令只走标准输入，不进登录 shell 的命令行')
  delete globalThis.simulateSSH
  await rm(path, { recursive: true })
})

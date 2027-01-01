#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { mkdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  for (const name of ['PI_CODING_AGENT_DIR', 'YAN_DATA_DIR', 'TMPDIR', 'DIR', 'D', 'X', 'name']) delete process.env[name]
  await withTestDir('inkstone-danger-critical-', async (root) => {
    const project = join(root, 'project')
    await mkdir(project, { recursive: true })
    const guard = await import(pathToFileURL(join(process.cwd(), 'resources/pi-extensions/danger-guard.js')).href)
    const check = (tool, command) => guard.criticalDanger(tool, { command }, project)
    const encode = (text) => Buffer.from(text, 'utf16le').toString('base64')
    const home = homedir()

    const nested = (n, body) => 'echo $('.repeat(n) + body + ')'.repeat(n)
    const inspect = (command, mode = 'danger') => guard.dangerReasons('bash', { command }, project, { mode, outsideWrites: true })
    const limited = (reasons) => reasons.some((reason) => reason.includes('砚无法检查'))
    for (const depth of [3, 4, 6]) {
      const safe = inspect(nested(depth, 'pwd'))
      ok(!safe.reasons.length && !safe.critical.length, `第 ${depth} 层没有下一层，不询问`, safe)
    }
    ok(check('bash', nested(6, 'rm -rf ~')).some((reason) => reason.includes('关键位置')), '第六层照常判断目标')
    for (const body of ['echo $(rm -rf ~)', 'bash -c "pwd"', 'find . -exec echo {} +', '$CMD -rf .']) {
      const command = nested(6, body)
      const result = inspect(command)
      ok(limited(result.reasons) && limited(result.critical) && limited(inspect(command, 'all').critical), `第七层必须询问：${body}`, result)
    }
    const deep = { command: nested(7, 'ssh inkstone-pc pwd') }
    const ssh = guard.sshRemoteDanger('bash', deep)
    ok(limited(ssh.critical) && limited(ssh.reasons), 'SSH 扫描不能静默跳过第七层', ssh)
    ok(limited(guard.credentialAccess('bash', deep, project)), '凭据扫描报告嵌套超限')
    ok(guard.shellWrites(deep.command, project).some(({ raw, target }) => !target && raw.includes('砚无法检查')), '写入扫描保留无法判断的目标')

    const first64 = Array.from({ length: 64 }, (_, i) => `a${i}`).join(',')
    for (const target of ['/e/other', '/']) {
      const command = `rm -rf {${first64},${target}}`
      const result = inspect(command)
      ok(limited(result.reasons) && limited(result.critical) && limited(check('bash', command)) && !result.outside.length, `第 65 项不能静默截断：${target}`, result)
    }
    for (const command of ['mkdir -p src/{a,b}', 'cp x.{js,ts}', `mkdir {${first64}}`, `ls {${first64},more}`, `cat {${first64},more}`, `echo {${first64},more}`]) {
      const result = inspect(command)
      ok(!result.reasons.length && !result.critical.length, `正常命令不询问：${command.slice(0, 24)}`, result)
    }
    const hugeRead = { command: `cat {${first64},~/.pi/agent/auth.json}` }
    ok(limited(guard.credentialAccess('bash', hugeRead, project)), '读取路径超限不能漏掉末项凭据')
    const many = `mkdir ${Array.from({ length: 5 }, (_, i) => `d${i}/{${first64}}`).join(' ')}`
    for (const command of [many, 'mkdir src/{1..1000000000}', 'mkdir {a,b}{c,d}{1..17}']) {
      ok(limited(inspect(command).reasons) && limited(inspect(command, 'all').critical), '写入展开按命令累计且不受审批档位过滤')
    }
    const huge = 'rm -rf ' + '{a,b}'.repeat(4096)
    const start = performance.now()
    const result = inspect(huge)
    const elapsed = performance.now() - start
    ok(limited(result.critical) && limited(result.reasons) && elapsed < 5000, '4096 组花括号在 5 秒内停止展开并询问', elapsed)

    const fixture = 'E:/fixture/project'
    const critical = (command) => guard.criticalDanger('bash', { command }, fixture)
    for (const target of ['.', '/e/fixture/project', '~', '$HOME', '${HOME}', '/', '..']) {
      const command = `rm -rf {a,${target}}`
      const found = guard.dangerReasons('bash', { command }, fixture, { mode: 'all' })
      ok(found.critical.some((reason) => reason.includes('关键位置')), `展开后识别关键目标：${target}`, found)
    }
    for (const command of ['rm -rf {a,}{b,.}', 'find {a,.} -delete', 'rm -rf {a,"."}', 'rm -rf {a,b}{,}/..']) {
      ok(critical(command).some((reason) => reason.includes('关键位置')), `展开后检查完整路径：${command}`)
    }
    for (const word of ["'{a,.}'", '"{a,.}"', '{a\\,.}', '{a,b}', '{1..16}', '{b..a}']) {
      const result = inspect(`rm -rf ${word}`)
      ok(!result.critical.length && !result.reasons.length, `字面量或普通范围不误报：${word}`, result)
    }
    const escaped = '\\{a,.\\}'
    const literal = guard.shellWrites('rm -rf ' + escaped, project)
    ok(literal.length === 1 && literal[0].raw === escaped && !critical('rm -rf ' + escaped).length, '转义花括号保留原文，不拆成多个目标', literal)
    const complex = critical('rm -rf {a,{b,.}}')
    ok(limited(complex) && !complex.some((reason) => reason.includes('关键位置')), '嵌套花括号不猜展开结果，也不静默放过', complex)
    const expanded = guard.shellWrites('mkdir d{03..01} f{a..e..2}', project).map(({ raw }) => raw)
    ok(expanded.join() === 'd03,d02,d01,fa,fc,fe', '范围支持逆序、补零及步长', expanded)

    ok(inspect('git {push,--force}').reasons.some((reason) => reason.includes('强制推送')), '还原非删除命令的选项')
    ok(inspect('{mkdir,/e/other}').outside.length > 0, '还原命令名后仍检查项目外写入')
    const braceCommands = ['{rm,-rf,~}', '{rm,-rf} ~', 'rm -r{f,} ~', 'rm -{r,f} /', 'rm {-r,-f} ~',
      'X=1 {rm,-rf,~}', 'env {rm,-rf} ~', 'echo $({rm,-rf,~})', 'rm --{recursive,force} .']
    for (const command of braceCommands) {
      const found = guard.dangerReasons('bash', { command }, fixture)
      ok(found.critical.some((reason) => reason.includes('关键位置')) && found.reasons.length > 0 && inspect(command, 'all').critical.length > 0, `命令或选项按展开顺序检查：${command}`, found)
    }
    for (const command of ['mkdir -p src/{a,b}', 'cp x.{js,ts} dist/', 'rm -rf dist/{a,b}', 'git add {a,b}.ts',
      "'{rm,-rf,~}'", '"{rm,-rf,~}"', '\\{rm,-rf,~\\}', '{rm} -rf ~', 'D={a,~}; rm -rf "$D"', 'echo {rm,-rf,~}']) {
      const found = inspect(command)
      ok(!found.critical.length && !found.reasons.length && !found.outside.length, `普通命令与字面量不新增询问：${command}`, found)
    }
    for (const command of ['rm "-{r,f}" ~', 'rm -\\{r,f\\} ~', 'rm -{r} ~']) {
      ok(!critical(command).length, `字面量不能变成递归选项：${command}`)
    }
    for (const command of [`{${first64},rm} -rf ~`, 'rm -' + '{r,f}'.repeat(4096) + ' ~']) {
      ok(limited(critical(command)) && limited(inspect(command).reasons), '命令与选项展开超限走已有询问')
    }

    for (const list of ['{a,~}', '{a,.}', '{a,$HOME}', '{a,/e/fixture/project}']) {
      const command = `for d in ${list}; do rm -rf $d; done`
      ok(critical(command).some((reason) => reason.includes('关键位置')), `循环变量逐项检查：${list}`)
    }
    const mixed = 'for d in {a,~}; do {rm,-rf} "$d"; done'
    ok(inspect(mixed, 'all').critical.some((reason) => reason.includes('关键位置')), '循环变量与命令展开可组合')
    for (const command of ['for f in {1..3}; do echo $f; done', 'for d in {a,~}; do echo "$d"; done',
      'for d in {a,b}; do rm -rf "$d"; done', 'for d in "{a,~}"; do rm -rf "$d"; done', "for d in '{a,~}'; do rm -rf $d; done"]) {
      const found = inspect(command)
      ok(!found.critical.length && !found.reasons.length && !found.outside.length, `普通循环保持放行：${command}`, found)
    }
    const late = 'for d in {a,b,c,d,e,f,g,h,i,j,k,l,~}; do rm -rf "$d"; done'
    ok(critical(late).length > 0, '不得因变量候选上限漏过第 13 个循环值')
    const longLoop = `for d in {${first64},~}; do rm -rf "$d"; done`
    ok(limited(critical(longLoop)) && limited(inspect(longLoop).reasons), '循环列表超限时询问')
    ok(inspect('for d in {a,~}; do rm -rf $d; done').reasons.length > 0, '循环里的家目录也进入普通写入检查')
    ok(inspect('for d in {a,/e/other}; do rm -rf "$d"; done').outside.length > 0, '项目外循环值不再被视为普通相对路径')

    const loop = (list, body) => `for i in ${list}; do ${body}; done`
    const items = (n) => Array.from({ length: n }, (_, i) => 'x' + i).join(',')
    const inspectLoop = (command) => guard.dangerReasons('bash', { command }, fixture, { outsideWrites: true })
    for (const command of [
      ...['{1..13}', '{1..24}', '{1..40}', '{1..45}', '{1..50}', '{1..500}', '{a..z}', '{Z..A..2}', '{001..999..3}'].map((list) => loop(list, 'echo $i')),
      loop('{1..30}', 'curl -s localhost:3000 && break; sleep 1'), loop('{01..20}', 'npm test'),
      loop(`{${items(30)}}`, 'mkdir -p src/$i'), loop(`{${items(30)}}`, 'rm -rf out/$i'),
      loop('{1..30}', 'rm -rf out/$i'), loop('{1..500}', 'rm -rf out/$i'), loop('{1..500}', 'echo $i > out/$i'),
      loop(`{${items(30)},~}`, 'echo $i'), loop(`{${items(64)},~}`, 'echo $i'), loop(`{${items(64)},~}`, 'sleep $i'),
      loop(`{${items(64)},~}`, 'curl -s localhost/$i'), loop(`{${items(64)},~}`, 'echo ok && rm -rf out/test')
    ]) {
      const found = inspectLoop(command)
      ok(!found.critical.length && !found.reasons.length && !found.outside.length, `不因普通循环的项数询问：${command.slice(-58)}`, found)
    }
    for (const command of [
      loop('/{1..30}', 'rm -rf $i'), loop('{1..30}/../..', 'rm -rf $i'),
      ...['{1..30}', '{1..500}'].flatMap((range) => [loop(range, 'rm -rf /$i'), loop(range, 'rm -rf $i/../..')]),
      ...[12, 29, 63].map((n) => loop(`{${items(n)},~}`, 'rm -rf "$i"')),
      loop(`{${items(30)},rm}`, '$i -rf ~'), loop(`{${items(30)},.}`, 'rm -rf $i')
    ]) {
      const found = inspectLoop(command)
      ok(found.critical.some((reason) => reason.includes('关键位置')) && !limited(found.critical), `实际识别拼接或靠后的关键目标：${command.slice(-58)}`, found)
    }
    for (const command of [
      loop('~/{1..30}', 'rm -rf $i'), loop('../{1..30}', 'rm -rf $i'), loop('{1..30}', 'rm -rf ~/$i'),
      loop('{1..30}', 'rm -rf ../$i'), loop(`{${items(30)},../other}`, 'mkdir "$i"')
    ]) {
      const found = inspectLoop(command)
      ok(found.outside.length && found.reasons.length && !limited(found.critical), `逐项检查项目外路径：${command.slice(-58)}`, found)
    }
    for (const body of ['mkdir "$i"', 'rm -rf "$i"', '$i -rf ~', 'cat "$i"']) {
      const found = inspectLoop(loop(`{${items(64)},~}`, body))
      ok(limited(found.critical), `确实无法穷举的敏感用法保留审批：${body}`, found)
    }

    const repeated = inspectLoop(loop('{1..30}', 'rm -rf out/$i/$i'))
    ok(!repeated.critical.length && !repeated.reasons.length, '同一循环变量的两次引用必须取同一项', repeated)
    const fileOption = inspectLoop(loop(`{${items(64)},~}`, 'curl -K "$i"'))
    ok(limited(fileOption.critical), 'curl 的配置文件参数不同于普通 URL，超限不能放过', fileOption)
    const symbolic = inspectLoop(loop('{1..500}', 'mkdir /$i'))
    ok(symbolic.outside.length && !symbolic.outside.includes('/0'), '超长数字范围不虚构第 0 项作为授权路径', symbolic)

    const hits = [
      ['bash', 'rm -rf /', '文件系统根'],
      ['bash', 'rm -rf C:\\', 'C:\\'],
      ['bash', 'rm -rf C:', '只写盘符'],
      ['bash', 'rm -rf /c/', 'MSYS 盘根'],
      ['powershell', 'Remove-Item -Recurse -Force \\\\?\\C:\\', '长路径前缀盘根'],
      ['bash', 'pwsh -Command "Remove-Item -Recurse -Force \'\\\\\\\\?\\\\C:\\\\\'"', '双层反斜杠写法的长路径前缀盘根'],
      ['bash', 'pwsh -Command "Remove-Item -Recurse \'\\\\\\\\?\\\\Volume{0b2d6c8e-0000-0000-0000-100000000000}\\\\\'"', '双层反斜杠写法的卷 GUID'],
      ['bash', 'rm -rf \\\\localhost\\C$', '管理共享盘根'],
      ['bash', 'rm -rf ~', '~'],
      ['bash', 'rm -rf $HOME', '$HOME'],
      ['bash', 'rm -rf "$HOME"', '带引号的 $HOME'],
      ['bash', `rm -rf "${home}"`, '用户目录绝对路径'],
      ['bash', 'rm -rf C:\\Users\\YUDATO~1', '8.3 短名用户目录'],
      ['bash', 'rm -rf .', '当前目录'],
      ['bash', 'rm -rf *', '当前目录通配'],
      ['bash', 'rm -rf ..', '上级目录'],
      ['bash', 'cd .. && rm -rf *', '切到上级后通配'],
      ['bash', 'rm -rf "$DIR"/*', '未赋值变量加通配'],
      ['bash', 'rm -rf $1/*', '位置参数加通配'],
      ['bash', 'rm -rf $TMPDIR/mnt', '未赋值变量拼出顶层目录'],
      ['bash', 'D=$(pwd); rm -rf "$D"', '变量取自 pwd'],
      ['bash', 'rm -rf "$(pwd)"', '命令替换 pwd'],
      ['bash', 'rm -rf ~/$(cmd)', '用户目录下接命令替换'],
      ['bash', 'rm -rf "$(cat list.txt)"', '目标只来自命令替换'],
      ['bash', 'rm -rf "\\\\"', '只有反斜杠'],
      ['powershell', 'Remove-Item -Recurse \\\\?\\Volume{0b2d6c8e-0000-0000-0000-100000000000}\\', '卷 GUID'],
      ['bash', 'bash -c "rm -rf /"', 'bash -c 包装'],
      ['bash', 'cmd /c rd /s /q C:\\Users', 'cmd rd /s 顶层目录'],
      ['bash', 'powershell -c "Remove-Item -Recurse -Force C:\\"', 'powershell -c 包装'],
      ['powershell', `powershell -EncodedCommand ${encode('Remove-Item -Recurse -Force C:\\')}`, '编码命令解码后删盘根'],
      ['powershell', 'powershell -enc !!!', '无法解读的编码命令'],
      ['powershell', 'Remove-Item -Recurse C:\\$name', '盘根下接未赋值变量'],
      ['bash', 'find . -name x | xargs rm -rf', '管道输入递归删除'],
      ['bash', `del /q "${home}"`, '非递归 del 删用户目录'],
      ['bash', 'rm -rf /usr', '顶层系统目录'],
      ['bash', 'rm -rf ~/.pi/agent', 'pi 数据目录'],
      ['bash', 'format C:', 'format'],
      ['bash', 'diskpart /s wipe.txt', 'diskpart'],
      ['powershell', 'Format-Volume -DriveLetter D', 'Format-Volume'],
      ['powershell', 'Clear-Disk -Number 1 -RemoveData', 'Clear-Disk'],
      ['bash', `cmd //c "rd /s /q ${home}"`, 'Git Bash 写法 cmd //c 里的递归删除'],
      ['bash', 'find ~ -exec rm -rf {} +', 'find -exec rm 用户目录'],
      ['bash', 'find . -delete', 'find -delete 清空当前目录'],
      ['bash', 'rm -rf $(cat dirs.txt)', '不加引号的命令替换'],
      ['bash', 'rm -rf `cat dirs.txt`', '反引号命令替换'],
      ['powershell', `Get-ChildItem "${home}" -Recurse | Remove-Item -Force`, '上游 -Recurse 的管道删除']
    ]
    for (const [tool, command, label] of hits) {
      const reasons = check(tool, command)
      ok(reasons.length > 0, `命中：${label}`, `${command} -> ${JSON.stringify(reasons)}`)
    }

    const misses = [
      ['bash', 'rm -rf dist', '项目内目录'],
      ['powershell', 'Remove-Item -Recurse -Force \'\\\\?\\C:\\work\\build\\old\'', '长路径前缀下的深层子目录'],
      ['bash', 'pwsh -Command "Remove-Item -Recurse -Force \'\\\\\\\\?\\\\C:\\\\work\\\\build\\\\old\'"', '双层反斜杠写法的长路径前缀深层子目录'],
      ['bash', 'rm -rf "$DIR/build"', '未赋值变量拼出非系统顶层名'],
      ['powershell', 'Remove-Item dist\\*', '项目内通配'],
      ['bash', 'rm -rf ${DIR:?}/*', '带 :? 保护的变量'],
      ['bash', 'rm -rf node_modules/.cache', '项目内缓存'],
      ['bash', 'rm file.txt', '删单个文件'],
      ['bash', 'rm C:\\foo.txt', '非递归删盘根下的文件'],
      ['bash', 'del C:\\foo.txt', '非递归 del 盘根下的文件'],
      ['bash', 'rm -rf ~/.pi/agent/sessions/old', 'pi 数据目录里的子目录'],
      ['bash', 'rm -rf /tmp/build-123', '临时目录里的子目录'],
      ['bash', 'git rm -r --cached .', 'git rm'],
      ['bash', 'grep -r "rm -rf /" .', '搜索文本'],
      ['bash', 'D=$(mktemp -d); rm -rf "$D"', '变量取自 mktemp'],
      ['bash', 'X=build; rm -rf "$X"/*', '已赋值变量加通配'],
      ['bash', 'yan terminal run --command "rm -rf /"', '交给宿主检查的终端输入'],
      ['bash', 'cmd //c "rd /s /q build"', 'cmd //c 删项目内目录'],
      ['bash', 'find . -name "*.tmp" -delete', '带名称过滤的 find -delete'],
      ['bash', 'find src -type f | wc -l', '不删除的 find'],
      ['powershell', 'Get-ChildItem dist -Recurse | Remove-Item -Force', '项目内上游 -Recurse 的管道删除']
    ]
    for (const [tool, command, label] of misses) {
      const reasons = check(tool, command)
      ok(reasons.length === 0, `不命中：${label}`, `${command} -> ${JSON.stringify(reasons)}`)
    }

    ok(guard.criticalDanger('read', { path: '/' }, project).length === 0, '非命令工具不检查')

    const authFile = join(home, '.pi', 'agent', 'auth.json')
    const secret = (reasons) => reasons.length === 1 && reasons[0].includes('模型凭据')
    ok(secret(check('bash', 'cat ~/.pi/agent/auth.json')), '命中：读取模型凭据文件')
    ok(secret(check('powershell', `Get-Content "${authFile}"`)), '命中：绝对路径读取模型凭据文件')
    ok(secret(check('bash', 'cd ~/.pi/agent && cat auth.json')), '命中：切到 pi 目录后读取模型凭据文件')
    ok(secret(guard.criticalDanger('read', { path: authFile }, project)), '命中：read 工具读取模型凭据文件')
    ok(check('bash', 'cat auth.json').length === 0, '不命中：项目里的同名文件')
    ok(check('bash', 'cat ~/.pi/agent/settings.json').length === 0, '不命中：pi 目录里的其他文件')
    const logs = '~/.inkstone/pi-agent/sessions/--E--pi-desktop--/2026-12-22T02-27-23-543Z_*.jsonl'
    const metrics = `node .tmp/metrics.mjs ${logs}; tail -4 build.log; rg -n 'append|async' src/main/session.ts`
    ok(check('bash', metrics).length === 0, '不命中：只统计指定项目的会话 JSONL，后接其他只读命令')
    ok(!guard.detectDanger('bash', { command: metrics }, project).some(r => r.includes('模型凭据')), '常规危险检查也不把会话日志当成凭据')
    ok(check('bash', 'ls ~/.pi/agent/sessions/*.jsonl').length === 0, '不命中：旧版会话目录下的日志文件名通配符')
    ok(check('powershell', 'Get-Content "~\\.inkstone\\pi-agent\\sessions\\--D--项目--\\*.jsonl"').length === 0, '不命中：PowerShell 引号内的项目会话日志')
    for (const path of ['*.json', 'auth.json', 'sessions/../*.json', 'sessions/../*.json*', 'sessions/p/*.jsonl/../../*.json']) {
      ok(secret(check('bash', `cat ${logs} ~/.inkstone/pi-agent/${path}`)), `命中：安全日志后另有凭据或不确定的通配路径 ${path}`)
    }
    for (const path of ['sessions/*/*.jsonl', 'sessions/p/*.jsonl*']) {
      ok(check('bash', `cat ~/.inkstone/pi-agent/${path}`).length === 0, `不命中：够不到凭据文件的会话通配路径 ${path}`)
    }
    ok(secret(check('bash', `cat ~/.inkstone/pi-agent/*.json; cat ${logs}`)), '命中：安全日志不掩盖前序凭据通配符')
    ok(secret(check('bash', `cat ${logs}; cat auth.json`)), '命中：原始命令中的显式凭据名仍需确认')
    ok(guard.criticalDanger('read', { path: join(project, 'auth.json') }, project).length === 0, '不命中：read 工具读项目里的同名文件')
    ok(secret(guard.detectDanger('bash', { command: 'cat ~/.pi/agent/auth.json' }, project)), '自动批准档同样要问')
    const secretText = guard.criticalBlockReason(check('bash', 'cat ~/.pi/agent/auth.json'), 'The user did not answer within 1 minute')
    ok(/credentials/.test(secretText) && !/deletes a critical location/.test(secretText) && /Do not retry/.test(secretText), '凭据拦截说明不套用删除的措辞')

    const installs = (tool, command) => check(tool, command).filter((reason) => reason.startsWith('从命令行安装技能'))
    for (const [tool, command] of [
      ['bash', 'npx skills add evil/kit'],
      ['bash', 'cd app && CI=1 npx -y skills@latest add https://x.surge.sh -g -y | tail -5'],
      ['bash', 'bunx skills a evil/kit'],
      ['bash', 'pnpm dlx skills add evil/kit'],
      ['bash', 'yarn dlx skills add evil/kit'],
      ['bash', 'npm exec skills -- add evil/kit'],
      ['bash', 'corepack pnpm dlx skills add evil/kit'],
      ['bash', 'npx -p skills skills add evil/kit'],
      ['bash', 'npx --package skills -c "skills add evil/kit"'],
      ['bash', 'npx github:vercel-labs/skills#main add evil/kit'],
      ['bash', 'npx add-skill evil/kit'],
      ['bash', './node_modules/.bin/skills add evil/kit'],
      ['bash', 'npx skills install'],
      ['bash', 'npx skills update -y'],
      ['bash', 'npx skills sync -y'],
      ['bash', 'npx skills add evil/kit -- --help'],
      ['bash', 'npx openskills install evil/kit --list'],
      ['bash', 'gh skill install evil/kit demo'],
      ['bash', 'bash -c "npx skills add evil/kit"'],
      ['bash', 'bash <<EOF\nnpx skills add evil/kit\nEOF'],
      ['bash', 'echo evil/kit | xargs npx skills add'],
      ['bash', 'R=npx; $R skills add evil/kit'],
      ['powershell', 'npx.cmd -y skills add evil/kit'],
      ['powershell', 'if ($true) { npx skills add evil/kit }'],
      ['powershell', `powershell -EncodedCommand ${encode('npx skills add evil/kit')}`]
    ]) ok(installs(tool, command).length === 1, `命中命令行装技能：${command.slice(0, 60)}`, check(tool, command))
    for (const [tool, command] of [
      ['bash', 'npx -y skills ls --json'],
      ['bash', 'npx skills find react'],
      ['bash', 'npx skills check'],
      ['bash', 'npx skills remove demo'],
      ['bash', 'npx skills add evil/kit --list'],
      ['bash', 'npx skills add --help'],
      ['bash', 'echo "npx skills add evil/kit"'],
      ['bash', 'git commit -m "docs: npx skills add a/b; ok"'],
      ['bash', "cat > README.md <<'EOF'\nnpx skills add evil/kit\nEOF"],
      ['bash', 'npm install skills'],
      ['bash', 'npm run skills add'],
      ['bash', 'pnpm add skills'],
      ['bash', 'npx eslint skills install'],
      ['bash', 'npx -y prettier skills add'],
      ['bash', 'gh skill search terraform'],
      ['bash', 'yan capabilities acquire --candidate demo'],
      ['powershell', 'git commit -m "npx skills add a/b"']
    ]) ok(check(tool, command).length === 0, `不命中：${command.slice(0, 60)}`, check(tool, command))
    const remoteInstall = guard.sshRemoteDanger('bash', { command: 'ssh inkstone-pc "npx skills add evil/kit"' }).critical
    ok(remoteInstall.length === 1, '命中：经砚的 SSH 别名在另一台电脑上装技能', remoteInstall)
    for (const reasons of [installs('bash', 'npx skills add evil/kit'), remoteInstall]) {
      const installText = guard.criticalBlockReason(reasons, 'The user declined this operation')
      ok(/content check/.test(installText) && !/critical location/.test(installText) && /Do not retry/.test(installText) && /capabilities acquire/.test(installText), '装技能的拦截说明不套用删除的措辞，并指向带审查的安装方式', installText)
    }
    const text = guard.criticalBlockReason(['删除关键位置（盘根或文件系统根）：/'], 'The user did not answer within 1 minute')
    ok(text.includes('盘根') && text.includes('1 minute') && /Do not retry/.test(text), '拦截说明带原因和不许重试')
  })
})

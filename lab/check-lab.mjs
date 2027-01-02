// 装完核对：文件逐个一致、缓存里的安装包换新、退化路径、砚赖着不退
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, mkdirSync, writeFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
const [, , setup, app, label] = process.argv; const L = process.env.LOCALAPPDATA
const run = (exe, args, opt = {}) => new Promise((res, rej) => { const t = Date.now(); const c = spawn(exe, args, { stdio: 'ignore', windowsVerbatimArguments: true, ...opt }); c.on('error', rej); c.on('exit', code => res({ code, ms: Date.now() - t })) })
const tree = d => new Map(readdirSync(d, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => { const p = join(e.parentPath, e.name); return [relative(d, p), createHash('md5').update(readFileSync(p)).digest('hex')] }))
const want = tree(app)
const same = dir => { const got = tree(dir); const bad = []; for (const [k, v] of want) if (got.get(k) !== v) bad.push(k); const extra = [...got.keys()].filter(k => !want.has(k)); return { bad: bad.slice(0, 5), badN: bad.length, extra } }
const dir = (() => { for (const d of readdirSync(join(L, 'Programs'))) if (existsSync(join(L, 'Programs', d, '砚.exe'))) return join(L, 'Programs', d) })()
const cache = join(L, 'yan-desktop-updater', 'installer.exe'); const say = (k, v) => console.log(JSON.stringify({ label, check: k, ...v }))
rmSync(cache, { force: true })
let r = await run(setup, ['--updated', '/S', `/D=${dir}`]); say('update', { ...r, ...same(dir), cached: existsSync(cache) && statSync(cache).size === statSync(setup).size })
console.log(execFileSync('icacls', [join(dir, '砚.exe')]).toString().trim()); console.log(execFileSync('icacls', [join(dir, 'resources', 'app.asar')]).toString().trim())
// 砚 20 秒不退：应由原流程结束它，再装好
spawn(join(dir, '砚.exe'), ['-e', 'setTimeout(()=>{},20000)'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' }); await new Promise(r => setTimeout(r, 300))
r = await run(setup, ['--updated', '/S', `/D=${dir}`]); say('stuck-app', { ...r, ...same(dir) })
// --force-run 会重开
r = await run(setup, ['--updated', '/S', '--force-run', `/D=${dir}`]); let started = false; for (let i = 0; i < 40 && !started; i++) { started = /砚|\.exe/.test(execFileSync('powershell', ['-c', `(Get-Process | ? { $_.Path -like '${dir}*' }).Count`]).toString().trim().replace(/^0?$/, '')) || +execFileSync('powershell', ['-c', `@(Get-Process | ? { $_.Path -like '${dir}*' }).Count`]).toString() > 0; await new Promise(r => setTimeout(r, 250)) }
say('force-run', { ...r, started }); execFileSync('powershell', ['-c', `Get-Process | ? { $_.Path -like '${dir}*' } | Stop-Process -Force; Start-Sleep 2`])
// 全新目录里已有同名旧文件：改名到不了位，要退回复制
const other = join(L, 'Programs', 'yan-conflict'); mkdirSync(join(other, 'resources'), { recursive: true }); writeFileSync(join(other, 'resources', 'app.asar'), 'old'); writeFileSync(join(other, 'keep.txt'), 'mine')
execFileSync('powershell', ['-c', "Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall | ? { $_.GetValue('DisplayName') -like '*砚*' -or $_.GetValue('Publisher') -eq 'Yu-DaTouX' } | Remove-Item -Recurse"])
r = await run(setup, ['/S', `/D=${other}`]); say('conflict-dir', { ...r, ...same(other) })

// 量一次静默更新安装的各段耗时：node install-lab.mjs <setup.exe> <标签>
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, readdirSync, statSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const [, , setup, label, other] = process.argv
const local = process.env.LOCALAPPDATA
const wait = ms => new Promise(r => setTimeout(r, ms))
const instDir = () => { if (process.env.LAB_DIR) return existsSync(join(process.env.LAB_DIR, '砚.exe')) ? process.env.LAB_DIR : undefined; for (const d of readdirSync(join(local, 'Programs'))) { const p = join(local, 'Programs', d); if (existsSync(join(p, '砚.exe'))) return p } }
const run = (exe, args) => new Promise((res, rej) => { const t = Date.now(); const c = spawn(exe, args, { stdio: 'ignore', windowsVerbatimArguments: true }); c.on('error', rej); c.on('exit', code => res({ code, ms: Date.now() - t })) })
const temps = () => { try { return readdirSync(tmpdir()).filter(n => /^ns.*\.tmp$/i.test(n)).map(n => join(tmpdir(), n)) } catch { return [] } }
if (!instDirSafe()) { const r = await run(other || setup, ['/S', ...(process.env.LAB_DIR ? [`/D=${process.env.LAB_DIR}`] : [])]); console.log(label, 'fresh install', r.code, r.ms) }
function instDirSafe() { try { return instDir() } catch { return undefined } }
const dir = instDir()
const count = d => { let n = 0; try { for (const e of readdirSync(d, { recursive: true, withFileTypes: true })) if (e.isFile()) n++ } catch {} return n }
for (let i = 0; i < 3; i++) {
  const marks = {}; const t0 = Date.now(); const mark = k => { marks[k] ??= Date.now() - t0 }
  // 模拟砚：安装器启动后过 0.8 秒才退完
  spawn(join(dir, '砚.exe'), ['-e', 'setTimeout(()=>{},800)'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' })
  await wait(150)
  const s0 = Date.now() - t0
  let done = false
  const p = run(setup, ['--updated', '/S', `/D=${dir}`]).then(r => { done = true; mark('exit'); return r })
  while (!done) {
    const ts = temps()
    for (const t of ts) {
      if (existsSync(join(t, 'old-uninstaller.exe'))) mark('uninstaller-start')
      if (existsSync(join(t, 'old-install'))) mark('moving-old')
      if (existsSync(join(t, 'app-64.7z'))) mark('payload-written')
      if (existsSync(join(t, '7z-out'))) mark('extracting')
    }
    if (marks['moving-old'] !== undefined && !existsSync(join(dir, '砚.exe'))) mark('old-gone')
    if (existsSync(join(dir, '.yan-new'))) mark('extracting')
    if (marks.extracting !== undefined && existsSync(join(dir, 'resources', 'app.asar'))) mark('new-asar-in-place')
    await wait(15)
  }
  const r = await p
  for (const k in marks) marks[k] -= s0
  console.log(JSON.stringify({ label, i, code: r.code, total: r.ms, marks, files: count(dir), left: existsSync(join(dir, '.yan-new')) }))
  await wait(1000)
}

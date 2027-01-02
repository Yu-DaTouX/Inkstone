// 云端 Windows 上实测安装包和自动更新用的工具：本机假 GitHub、装/开/关砚、连界面、看进程、比对文件。
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto'
import { appendFileSync, closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { createSecureServer } from 'node:http2'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const OUT = process.env.LAB_OUT || join(process.cwd(), 'lab-out')
mkdirSync(OUT, { recursive: true })
const t0 = Date.now()
export const log = (...parts) => {
  const line = `[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}] ${parts.map((p) => typeof p === 'string' ? p : JSON.stringify(p)).join(' ')}`
  console.log(line)
  appendFileSync(join(OUT, 'log.txt'), line + '\n')
}
export const results = []
export const check = (ok, name, detail) => {
  results.push({ ok: !!ok, name, ...(detail === undefined ? {} : { detail }) })
  log(ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : detail)
  return !!ok
}
export const note = (name, value) => { results.push({ note: name, value }); log('NOTE', name, value) }
export const finish = () => {
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2))
  const bad = results.filter((r) => r.ok === false)
  printImages()
  console.log(`\n==== ${results.filter((r) => r.ok).length} 过，${bad.length} 不过 ====`)
  for (const r of results) console.log(r.ok === undefined ? `  · ${r.note}: ${JSON.stringify(r.value)}` : `  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : ' ' + JSON.stringify(r.detail ?? '')}`)
  process.exit(bad.length ? 1 : 0)
}

// 产物下载的域名云端看不到，截图缩小后直接打进日志
const printImages = () => {
  const list = readdirSync(OUT).filter((n) => n.endsWith('.png')).slice(0, 24)
  if (!list.length || process.env.LAB_NO_IMG) return
  ps(`Add-Type -AssemblyName System.Drawing
$codec=[System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | ? { $_.MimeType -eq 'image/jpeg' }
$q=New-Object System.Drawing.Imaging.EncoderParameters 1; $q.Param[0]=New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality),55L
Get-ChildItem '${OUT.replaceAll("'", "''")}' -Filter *.png | % { $i=[System.Drawing.Image]::FromFile($_.FullName); $w=[Math]::Min(1000,$i.Width); $b=New-Object System.Drawing.Bitmap $i,$w,([int]($i.Height*$w/$i.Width)); $b.Save(($_.FullName -replace 'png$','jpg'),$codec,$q); $b.Dispose(); $i.Dispose() }`, 120_000)
  for (const n of list) { const f = join(OUT, n.replace(/png$/, 'jpg')); if (existsSync(f)) console.log(`IMG ${n.replace(/png$/, 'jpg')} ${readFileSync(f).toString('base64')}`) }
}

export const ps = (script, timeout = 60_000) => {
  const file = join(tmpdir(), `lab-${process.pid}-${Math.random().toString(36).slice(2)}.ps1`)
  writeFileSync(file, '\ufeff[Console]::OutputEncoding=[Text.Encoding]::UTF8\n$ProgressPreference="SilentlyContinue"\n' + script)
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 64e6 })
  rmSync(file, { force: true })
  return `${r.stdout ?? ''}${r.stderr ? '\n[stderr] ' + r.stderr : ''}`.trim()
}
const psJson = (script) => { const text = ps(script); try { const v = JSON.parse(text || '[]'); return Array.isArray(v) ? v : [v] } catch { log('ps 不是 JSON：', text.slice(0, 400)); return [] } }

export const LOCAL = process.env.LOCALAPPDATA
export const ROAMING = process.env.APPDATA
export const USER_DATA = join(ROAMING, 'yan-desktop')
export const INK = join(homedir(), '.inkstone')
export const CACHE = join(LOCAL, 'yan-desktop-updater')
export const EXE = '砚.exe'

// ---- 进程与窗口
export const processes = (filter = () => true) => psJson('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress').filter(filter)
export const appProcesses = (dir) => processes((p) => p.ExecutablePath && p.ExecutablePath.toLowerCase().startsWith(dir.toLowerCase() + '\\'))
export const mainProcess = (list) => list.find((p) => p.Name === EXE && !/--type=/.test(p.CommandLine ?? '') && !/\.(m?js|cjs)\b|\s-e\s/.test(p.CommandLine ?? ''))
export const piProcesses = (list) => list.filter((p) => /pi-runtime[\\/]/.test(p.CommandLine ?? ''))
export const windows = () => psJson('Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object Id,ProcessName,MainWindowTitle | ConvertTo-Json -Compress')
let shots = 0
export const screenshot = (name) => {
  const file = join(OUT, `${String(++shots).padStart(2, '0')}-${name}.png`)
  const out = ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.SystemInformation]::VirtualScreen
$m=New-Object System.Drawing.Bitmap $b.Width,$b.Height
$g=[System.Drawing.Graphics]::FromImage($m); $g.CopyFromScreen($b.Left,$b.Top,0,0,$m.Size); $m.Save('${file.replaceAll("'", "''")}'); "$($b.Width)x$($b.Height)"`)
  log('截屏', basename(file), out.slice(0, 200))
}
export const waitFor = async (label, fn, ms, step = 500) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) { log(`等不到：${label}（${ms / 1000}s）`); return null }
    await sleep(step)
  }
}
export const dump = (label, dir) => {
  screenshot(label)
  log('窗口', windows())
  log('进程', processes((p) => /砚|setup|uninst|Inkstone/i.test(`${p.Name} ${p.CommandLine}`)).map((p) => [p.ProcessId, p.ParentProcessId, p.Name, (p.CommandLine ?? '').slice(0, 200)]))
  if (dir) log('目录', existsSync(dir) ? readdirSync(dir).slice(0, 60) : '没有')
}

// ---- 安装
export const runExe = (exe, args, { env, cwd, timeout = 300_000 } = {}) => new Promise((done) => {
  const started = Date.now()
  const child = spawn(exe, args, { stdio: 'ignore', windowsVerbatimArguments: true, env: { ...process.env, ...env }, cwd })
  const timer = setTimeout(() => { done({ code: 'timeout', ms: Date.now() - started, pid: child.pid }) }, timeout)
  child.on('error', (error) => { clearTimeout(timer); done({ code: String(error), ms: Date.now() - started }) })
  child.on('exit', (code) => { clearTimeout(timer); done({ code, ms: Date.now() - started }) })
})
const INSTALL_KEYS = ['HKCU', 'HKLM']
export const installInfo = () => psJson(`$out=@(); foreach($h in 'HKCU','HKLM'){ foreach($k in (Get-ChildItem "$($h):\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall" -ErrorAction SilentlyContinue)){ $p=Get-ItemProperty $k.PSPath; if($p.DisplayName -like '*砚*'){ $loc=(Get-ItemProperty "$($h):\\Software\\$($k.PSChildName)" -ErrorAction SilentlyContinue).InstallLocation; $out+=[pscustomobject]@{Hive=$h;Key=$k.PSChildName;Name=$p.DisplayName;Version=$p.DisplayVersion;Uninstall=$p.UninstallString;Location=$loc;SizeKB=$p.EstimatedSize} } } }; ConvertTo-Json @($out) -Compress`)
export const installDir = () => installInfo()[0]?.Location
export const fileList = (dir) => {
  const out = new Map()
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue
    const p = join(e.parentPath ?? e.path, e.name)
    out.set(p.slice(dir.length + 1).toLowerCase(), p)
  }
  return out
}
export const sha = (file, algorithm = 'sha1', encoding = 'hex') => new Promise((done, fail) => { const h = createHash(algorithm); createReadStream(file, { highWaterMark: 1 << 20 }).on('data', (c) => h.update(c)).on('end', () => done(h.digest(encoding))).on('error', fail) })
// 从安装包里直接解出来的文件当标准答案
export const referenceTree = (setup, name) => {
  const base = join(process.env.RUNNER_TEMP || tmpdir(), `ref-${name}`)
  if (existsSync(join(base, 'app'))) return join(base, 'app')
  mkdirSync(join(base, 'x'), { recursive: true })
  execFileSync('7z', ['x', '-y', `-o${join(base, 'x')}`, setup], { stdio: 'ignore' })
  const inner = [...fileList(join(base, 'x')).values()].find((p) => /app-64\.7z$/i.test(p))
  execFileSync('7z', ['x', '-y', `-o${join(base, 'app')}`, inner], { stdio: 'ignore' })
  return join(base, 'app')
}
const EXTRA = /^(uninstall 砚\.exe|uninstallericon\.ico)$/i
export const compareTree = async (dir, ref, { ignore = () => false } = {}) => {
  const a = fileList(dir); const b = fileList(ref)
  const missing = [...b.keys()].filter((k) => !a.has(k)); const extra = [...a.keys()].filter((k) => !b.has(k) && !EXTRA.test(k) && !ignore(k))
  const changed = []
  for (const [k, p] of b) { const q = a.get(k); if (!q || ignore(k)) continue; if (statSync(p).size !== statSync(q).size || await sha(p) !== await sha(q)) changed.push(k) }
  return { files: a.size, missing: missing.slice(0, 10), missingCount: missing.length, extra: extra.slice(0, 10), extraCount: extra.length, changed: changed.slice(0, 10), changedCount: changed.length }
}

// ---- 测试钥匙：当场生成，只在这台一次性机器的内存里
const OFFICIAL = 'MCowBQYDK2VwAyEAY000rAogvYLR3dnTn8Lzx4Z1bnP3RZ6OtER7X25d+To='
export const makeKey = () => { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { pub: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), priv: privateKey } }
export const TEST_KEY = makeKey()
export const signUpdate = async (version, name, file, key = TEST_KEY) => sign(null, Buffer.from(`Inkstone update signature v1\nversion: ${version}\nfile: ${name}\nsha512: ${await sha(file, 'sha512', 'base64')}\n`, 'utf8'), key.priv).toString('base64')
// 把装好的那份里的正式公钥原地换成测试公钥（一样长），其余字节不动
export const trustTestKey = (dir) => {
  const file = join(dir, 'resources', 'app.asar')
  const data = readFileSync(file)
  const at = data.indexOf(OFFICIAL)
  if (at < 0) throw new Error('app.asar 里没找到正式公钥')
  const fd = openSync(file, 'r+')
  let count = 0
  for (let i = at; i >= 0; i = data.indexOf(OFFICIAL, i + 1)) { writeSync(fd, TEST_KEY.pub, i, 'latin1'); count++ }
  closeSync(fd)
  log(`换成测试公钥 ${count} 处`)
}

// ---- 假 GitHub
const HOSTS = ['github.com', 'api.github.com', 'release-assets.githubusercontent.com']
const HOSTS_FILE = 'C:\\Windows\\System32\\drivers\\etc\\hosts'
export async function fakeGithub() {
  const dir = join(process.env.RUNNER_TEMP || tmpdir(), 'lab-cert')
  mkdirSync(dir, { recursive: true })
  const openssl = existsSync('C:\\Program Files\\Git\\usr\\bin\\openssl.exe') ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe' : 'openssl'
  const o = (...args) => execFileSync(openssl, args, { cwd: dir, stdio: 'pipe', env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
  if (!existsSync(join(dir, 'leaf.crt'))) {
    o('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', 'ca.key', '-out', 'ca.crt', '-subj', '/CN=Inkstone Lab CA', '-addext', 'basicConstraints=critical,CA:TRUE')
    o('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=github.com')
    writeFileSync(join(dir, 'ext.cnf'), `subjectAltName=${HOSTS.map((h) => 'DNS:' + h).join(',')}\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n`)
    o('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-out', 'leaf.crt', '-extfile', 'ext.cnf')
    execFileSync('certutil', ['-addstore', '-f', 'Root', join(dir, 'ca.crt')], { stdio: 'ignore' })
  }
  const original = readFileSync(HOSTS_FILE, 'utf8')
  writeFileSync(HOSTS_FILE, original + '\r\n' + HOSTS.map((h) => `127.0.0.1 ${h}`).join('\r\n') + '\r\n')
  spawnSync('ipconfig', ['/flushdns'], { stdio: 'ignore' })
  const gh = {
    releases: new Map(), latest: undefined, hits: [], bytes: 0, sockets: new Set(),
    fault: {}, // { offline, cutAfter, tamper, mbps, status: { [文件名]: 码 } }
    async publish(version, folder, { key = TEST_KEY, notes = `测试版 ${version} 的更新说明`, files } = {}) {
      const names = readdirSync(folder)
      const setup = names.find((n) => /-setup\.exe$/.test(n))
      const assets = new Map(names.map((n) => [n, join(folder, n)]))
      const sig = key ? await signUpdate(version, setup, join(folder, setup), key) : null
      if (sig) assets.set(`${setup}.sig`, Buffer.from(sig + '\n'))
      for (const [n, v] of Object.entries(files ?? {})) assets.set(n, v)
      this.releases.set(`v${version}`, { version, assets, notes })
      this.latest = `v${version}`
    },
    restore() { writeFileSync(HOSTS_FILE, original); spawnSync('ipconfig', ['/flushdns'], { stdio: 'ignore' }) },
    resetCount() { this.bytes = 0; this.hits = [] }
  }
  const body = async (req, res, source) => {
    const total = Buffer.isBuffer(source) ? source.length : statSync(source).size
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
    const start = range ? Number(range[1]) : 0
    const end = range && range[2] ? Math.min(Number(range[2]), total - 1) : total - 1
    res.writeHead(range ? 206 : 200, { 'content-type': 'application/octet-stream', 'content-length': end - start + 1, 'accept-ranges': 'bytes', ...(range ? { 'content-range': `bytes ${start}-${end}/${total}` } : {}) })
    const fd = Buffer.isBuffer(source) ? null : openSync(source, 'r')
    try {
      const chunk = Buffer.allocUnsafe(256 * 1024)
      for (let at = start; at <= end;) {
        if (gh.fault.offline) { res.stream ? res.stream.session?.destroy() : res.socket?.destroy(); return }
        const want = Math.min(chunk.length, end - at + 1)
        const n = fd === null ? source.copy(chunk, 0, at, at + want) : readSync(fd, chunk, 0, want, at)
        const data = Buffer.from(chunk.subarray(0, n))
        if (gh.fault.tamper && /setup\.exe$/.test(req.url.split('?')[0]) && at <= gh.fault.tamper && gh.fault.tamper < at + n) data[gh.fault.tamper - at] ^= 0xff
        await new Promise((r) => { res.write(data, () => r()); res.once('close', r); if (res.destroyed || res.stream?.destroyed) r() })
        res.removeAllListeners('close')
        at += n; gh.bytes += n
        if (gh.fault.cutAfter && gh.bytes >= gh.fault.cutAfter) { gh.fault.offline = true; gh.fault.cutAfter = 0; log(`断网：已发 ${gh.bytes}`); for (const s of gh.sockets) s.destroy() ; return }
        if (gh.fault.mbps) { gh.clock = Math.max(Date.now(), gh.clock ?? 0) + n / (gh.fault.mbps * 1048576) * 1000; await sleep(gh.clock - Date.now()) }
        if (res.destroyed || res.stream?.destroyed) return
      }
      res.end()
    } finally { if (fd !== null) closeSync(fd) }
  }
  const server = createSecureServer({ key: readFileSync(join(dir, 'leaf.key')), cert: readFileSync(join(dir, 'leaf.crt')), allowHTTP1: true }, (req, res) => {
    const host = String(req.headers[':authority'] ?? req.headers.host ?? '').split(':')[0]
    const url = new URL(req.url, `https://${host}`)
    gh.hits.push([host, req.method, url.pathname, req.headers.range ?? ''])
    const json = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
    const gone = () => { res.writeHead(404); res.end('Not Found') }
    const view = (r) => ({ tag_name: `v${r.version}`, html_url: `https://github.com/Yu-DaTouX/Inkstone/releases/tag/v${r.version}`, body: r.notes, assets: [...r.assets.keys()].map((name) => ({ name, browser_download_url: `https://github.com/Yu-DaTouX/Inkstone/releases/download/v${r.version}/${encodeURIComponent(name)}` })) })
    const latest = gh.releases.get(gh.latest)
    const p = url.pathname
    if (host === 'api.github.com') {
      if (gh.fault.apiStatus) return json({ message: 'rate limit' }, gh.fault.apiStatus)
      if (p === '/repos/Yu-DaTouX/Inkstone/releases/latest' && latest) return json(view(latest))
      const tag = /\/releases\/tags\/(.+)$/.exec(p)?.[1]
      const r = tag && gh.releases.get(decodeURIComponent(tag))
      return r ? json(view(r)) : json({ message: 'Not Found' }, 404)
    }
    if (host === 'github.com') {
      if (p === '/Yu-DaTouX/Inkstone/releases.atom') { res.writeHead(200, { 'content-type': 'application/atom+xml' }); return res.end(`<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${[...gh.releases.values()].reverse().map((r) => `<entry><id>tag:github.com,2008:Repository/1/v${r.version}</id><link rel="alternate" type="text/html" href="https://github.com/Yu-DaTouX/Inkstone/releases/tag/v${r.version}"/><title>v${r.version}</title><content type="html">notes</content></entry>`).join('')}</feed>`) }
      if (p === '/Yu-DaTouX/Inkstone/releases/latest' && latest && !/json/.test(req.headers.accept ?? '')) { res.writeHead(302, { location: `https://github.com/Yu-DaTouX/Inkstone/releases/tag/v${latest.version}` }); return res.end() }
      if (/^\/Yu-DaTouX\/Inkstone\/releases\/tag\//.test(p)) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html></html>') }
      if (p === '/Yu-DaTouX/Inkstone/releases/latest' && latest) return json({ tag_name: `v${latest.version}` })
      const m = /^\/Yu-DaTouX\/Inkstone\/releases\/download\/([^/]+)\/([^/]+)$/.exec(p)
      const name = m && decodeURIComponent(m[2])
      if (!m || !gh.releases.get(decodeURIComponent(m[1]))?.assets.has(name)) return gone()
      if (gh.fault.status?.[name]) { res.writeHead(gh.fault.status[name]); return res.end('lab') }
      res.writeHead(302, { location: `https://release-assets.githubusercontent.com/lab/${m[1]}/${m[2]}?se=lab&sig=abc%2Bdef` })
      return res.end()
    }
    const m = /^\/lab\/([^/]+)\/([^/]+)$/.exec(p)
    const source = m && gh.releases.get(decodeURIComponent(m[1]))?.assets.get(decodeURIComponent(m[2]))
    if (!source) return gone()
    void body(req, res, source).catch((e) => { log('server', String(e)); try { res.destroy?.() } catch {} })
  })
  server.on('connection', (s) => { if (gh.fault.offline) return s.destroy(); gh.sockets.add(s); s.on('close', () => gh.sockets.delete(s)); s.on('error', () => {}) })
  server.on('secureConnection', (s) => s.on('error', () => {}))
  server.on('sessionError', () => {}); server.on('tlsClientError', () => {}); server.on('error', (e) => log('server error', String(e)))
  await new Promise((done) => server.listen(443, '127.0.0.1', done))
  log('假 GitHub 就绪')
  return gh
}

// ---- 开砚、连界面
export async function connect(port, ms = 90_000, match = (e) => e.url.startsWith('file:') && /index\.html/.test(e.url)) {
  const end = Date.now() + ms
  let target
  while (!target && Date.now() < end) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((e) => e.type === 'page' && match(e)) } catch {}
    if (!target) await sleep(150)
  }
  if (!target) throw new Error('连不上界面')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done, fail) => { ws.onopen = done; ws.onerror = () => fail(new Error('ws')) })
  let seq = 0; const pending = new Map(); const errors = []
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) } else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text) }
  ws.onclose = () => { for (const done of pending.values()) done({ closed: true }); pending.clear() }
  const call = (method, params = {}) => new Promise((done) => { if (ws.readyState !== 1) return done({ closed: true }); const id = ++seq; pending.set(id, done); ws.send(JSON.stringify({ id, method, params })) })
  const ev = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.closed) throw new Error('界面连接已断')
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text)
    return r.result?.result?.value
  }
  await call('Runtime.enable'); await call('Page.enable')
  const shot = async (name) => { const r = await call('Page.captureScreenshot', { format: 'png' }); if (r.result) writeFileSync(join(OUT, `${String(++shots).padStart(2, '0')}-${name}.png`), Buffer.from(r.result.data, 'base64')) }
  return { call, ev, shot, errors, close: () => ws.close() }
}
let nextPort = 9310
export async function startApp(exe, { env = {}, args = [], unlock } = {}) {
  const port = nextPort++
  const clean = { ...process.env, ...env }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete clean[k]
  const started = Date.now()
  const child = spawn(exe, [`--remote-debugging-port=${port}`, ...args], { detached: true, stdio: 'ignore', env: clean })
  child.unref()
  const app = { exe, child, port, started, exit: null }
  child.on('exit', (code) => { app.exit = { code, ms: Date.now() - started } })
  if (unlock) {
    const gate = await connect(port, 60_000, (e) => e.url.startsWith('data:text/html'))
    app.gateMs = Date.now() - started; await sleep(500); await gate.shot('便携版密码窗口')
    await gate.ev(unlock === 'skip' ? `document.getElementById('skip').click()` : `(() => { const p = document.getElementById('password'), c = document.getElementById('confirm'); p.value = ${JSON.stringify(unlock)}; c.value = ${JSON.stringify(unlock)}; document.getElementById('submit').click() })()`)
    gate.close()
  }
  app.ui = await connect(port)
  app.pageMs = Date.now() - started
  app.composer = await waitFor('输入框', () => app.ui.ev(`!!document.querySelector('[data-testid="composer-input"]')`).catch(() => false), 60_000, 100)
  app.composerMs = Date.now() - started
  app.ready = await waitFor('pi 连上', () => app.ui.ev(`window.yan.agentStatus().then((s) => s?.state === 'ready')`).catch(() => false), 90_000, 200)
  app.readyMs = Date.now() - started
  log(`砚已开 页面 ${app.pageMs} ms，输入框 ${app.composerMs} ms，pi 就绪 ${app.readyMs} ms`)
  return app
}
export const quit = async (app, ms = 60_000) => {
  await app.ui.ev('void window.yan.win.requestExit(); true').catch(() => {})
  const gone = await waitFor('砚退出', () => app.exit, ms, 100)
  app.ui.close()
  return gone
}
export const status = (app) => app.ui.ev('window.yan.appUpdate.status()')
export const waitPhase = async (app, phases, ms = 180_000) => {
  let last
  const hit = await waitFor(`更新状态 ${phases}`, async () => { last = await status(app).catch((e) => ({ phase: String(e) })); return phases.includes(last.phase) && last }, ms, 300)
  return hit ?? last
}
export async function chat(app, text) {
  await app.ui.ev(`(() => { const el = document.querySelector('[data-testid="composer-input"]'); el.focus(); return true })()`)
  await app.ui.call('Input.insertText', { text })
  await sleep(300)
  for (const type of ['keyDown', 'keyUp']) await app.ui.call('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) })
}
export const sessionFiles = () => { const dir = join(INK, 'pi-agent', 'sessions'); return existsSync(dir) ? [...fileList(dir).values()].filter((p) => p.endsWith('.jsonl')) : [] }
export const appLogs = (dir = join(USER_DATA, 'logs')) => existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.log')).sort().map((n) => readFileSync(join(dir, n), 'utf8')).join('\n') : ''
export const updateLog = (dir) => appLogs(dir).split('\n').filter((l) => /更新|Update|update/.test(l))

export function seedUser(fakePort, project) {
  mkdirSync(project, { recursive: true }); writeFileSync(join(project, 'README.md'), '# 实测项目\n')
  const pi = join(INK, 'pi-agent'); const yan = join(INK, 'yan')
  mkdirSync(pi, { recursive: true }); mkdirSync(yan, { recursive: true })
  const model = { id: 'fake-model', name: 'Fake', reasoning: false, input: ['text', 'image'], contextWindow: 400000, maxTokens: 32000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
  writeFileSync(join(pi, 'models.json'), JSON.stringify({ providers: { fake: { baseUrl: `http://127.0.0.1:${fakePort}/v1`, api: 'openai-responses', apiKey: 'fake-key', models: [model] } } }))
  writeFileSync(join(pi, 'settings.json'), JSON.stringify({ defaultProvider: 'fake', defaultModel: 'fake-model' }))
  writeFileSync(join(yan, 'desktop.json'), JSON.stringify({ cwd: project, recentCwds: [project], lang: 'zh-CN', closeAction: 'quit' }))
}
// 跳过首次引导，和用户点完引导后的状态一样
export const skipGuide = async (app) => { await app.ui.ev(`localStorage.setItem('yan.onboarded', '2'); location.reload(); true`); await sleep(1500); await waitFor('输入框', () => app.ui.ev(`!!document.querySelector('[data-testid="composer-input"]')`).catch(() => false), 60_000, 200); await waitFor('pi 连上', () => app.ui.ev(`window.yan.agentStatus().then((s) => s?.state === 'ready')`).catch(() => false), 60_000, 200) }
// 点了安装以后：砚退出 → 安装器跑 → 砚被重新打开
export async function watchInstall(app, dir, { ms = 180_000, relaunch = true } = {}) {
  const t = Date.now(); const marks = {}
  const mark = (k) => { if (marks[k] === undefined) { marks[k] = Date.now() - t; log('时间线', k, marks[k]) } }
  let shotAt = 45_000
  for (;;) {
    if (app?.exit) mark('砚退出')
    const list = processes((p) => /setup\.exe/i.test(p.Name ?? '') || p.Name === EXE || /uninst/i.test(p.Name ?? ''))
    const setup = list.filter((p) => /setup\.exe/i.test(p.Name))
    const main = mainProcess(list.filter((p) => p.Name === EXE && p.ProcessId !== app?.child.pid))
    if (setup.length) mark('安装器在跑')
    if (marks['安装器在跑'] !== undefined && !setup.length) mark('安装器结束')
    if (main && marks['砚退出'] !== undefined) { mark('新砚打开'); marks.newPid = main.ProcessId; marks.cmd = main.CommandLine }
    if (marks['安装器结束'] !== undefined && (!relaunch || marks['新砚打开'] !== undefined)) return marks
    if (Date.now() - t > shotAt) { dump(`安装中-${Math.round(shotAt / 1000)}s`, dir); shotAt += 45_000 }
    if (Date.now() - t > ms) { dump('安装超时', dir); marks.timeout = true; return marks }
    await sleep(150)
  }
}
export const closeByWindow = async (pid, ms = 60_000) => {
  spawnSync('taskkill', ['/PID', String(pid)], { stdio: 'ignore' })
  return !!(await waitFor('窗口关闭后退出', () => !processes((p) => p.ProcessId === pid).length, ms, 700))
}
export const killAll = (dir) => { for (const p of appProcesses(dir)) spawnSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F'], { stdio: 'ignore' }) }

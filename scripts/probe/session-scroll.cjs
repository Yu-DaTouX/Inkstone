// npm run tokens:v3 后用 Electron 直接运行此文件；不启动宿主、preload 或模型。
const { app, BrowserWindow } = require('electron')
const { build } = require('esbuild')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

const dir = mkdtempSync(join(tmpdir(), 'yan-session-scroll-'))
app.setPath('userData', dir)
app.commandLine.appendSwitch('force-device-scale-factor', '1')

app.whenReady().then(async () => {
  await build({
    entryPoints: ['scripts/fixtures/session-scroll.jsx'], outfile: join(dir, 'scene.js'),
    bundle: true, jsx: 'automatic', format: 'esm', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.glob': 'emptyGlob' },
    banner: { js: 'function emptyGlob(){return {}}' },
    loader: { '.ttf': 'file', '.woff': 'file', '.woff2': 'file', '.png': 'file', '.svg': 'file' }
  })
  writeFileSync(join(dir, 'scene.html'), `<!DOCTYPE html><meta charset=utf-8><link rel=stylesheet href=scene.css>
    <style>#root{display:flex;width:1050px;max-width:100%;height:780px;max-height:100vh;margin:auto}</style><div id=root></div>
    <script>localStorage.setItem('yan:home-background','{"mode":"none"}')</script><script type=module src=scene.js></script>`)
  const win = new BrowserWindow({
    show: false, focusable: false, width: 1600, height: 928, useContentSize: true,
    webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, zoomFactor: 1.12 }
  })
  const web = win.webContents
  web.setFrameRate(90)
  let failed = false, deferred = 0
  web.on('console-message', event => {
    if (event.message.startsWith('ResizeObserver loop completed with undelivered notifications')) { deferred++; return }
    if (event.level === 'error') { failed = true; console.error(event.message) }
  })
  await win.loadFile(join(dir, 'scene.html'))
  const js = code => web.executeJavaScript(code)
  console.log('逐帧记录：', dir, await js('[innerWidth,innerHeight,devicePixelRatio]'))
  for (const speed of ['slow', 'wheel', 'fast']) {
    let peakKiB = 0
    const timer = setInterval(() => {
      const renderer = app.getAppMetrics().find(p => p.pid === web.getOSProcessId())
      peakKiB = Math.max(peakKiB, renderer?.memory.workingSetSize ?? 0)
    }, 100)
    const result = await js(`measureScroll('${speed}')`)
    clearInterval(timer)
    const s = result.summary
    s.peakKiB = peakKiB
    writeFileSync(join(dir, `${speed}.json`), JSON.stringify(result))
    console.log(JSON.stringify(s))
    if (s.missed || s.travel < 10000 || s.maxError > 2) failed = true
  }
  const checks = await js('checkSession()')
  const width = () => js("document.querySelector('.v3-stream').clientWidth")
  const before = await width()
  win.setContentSize(940, 928)
  const atBottom = `(() => { const b = document.querySelector('.v3-stream'); return Math.abs(b.scrollHeight - b.scrollTop - b.clientHeight) <= 2 && !!b.querySelector('.v3-stream-row--tail') })()`
  await new Promise(resolve => setTimeout(resolve, 600))
  checks.resized = (await width()) < before && await js(atBottom)
  web.setZoomFactor(.9)
  await new Promise(resolve => setTimeout(resolve, 600))
  checks.zoomOut = await js(atBottom)
  web.setZoomFactor(1.25)
  await new Promise(resolve => setTimeout(resolve, 600))
  checks.zoomed = await js(atBottom)
  console.log(JSON.stringify(checks), 'ResizeObserver deferred:', deferred)
  app.exit(failed || Object.values(checks).some(v => !v) ? 1 : 0)
}).catch(error => { console.error(error); app.exit(1) })

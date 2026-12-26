// iOS 模拟器截图：起一台内容固定的假电脑，把 App 装进模拟器，配对、首页、会话各截一遍。
// 只在 macOS 上跑（.github/workflows/ios.yml）：node scripts/ios-screenshots.mjs <App.app> <输出目录>
// 只要假电脑：node scripts/ios-screenshots.mjs --host（打印能粘进 App 的配对码后常驻）
import { execFile, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { inflateSync } from 'node:zlib'
import { build } from 'esbuild'

const PORT = 37871
const REPORT_PORT = 37872
const BUNDLE_ID = 'com.yudatoux.yan.mobile'
// 每行一台：型号、文件名前缀、是否截横屏。带主屏键的 SE 是最矮的一档
const DEVICES = [['iPhone 17', 'iphone', true], ['iPhone SE (3rd generation)', 'se', false], ['iPad mini (A17 Pro)', 'ipad', false]]

const MIN = 60_000
const now = Date.now()
const model = { id: 'demo', provider: 'demo', name: '示例模型', input: ['text', 'image'], reasoning: true, contextWindow: 200_000 }
const session = (id, title, projectId, ago, extra) => ({ id, title, projectId, cwdName: projectId, updatedAt: now - ago, lastActivityAt: now - ago, messageCount: 6, ...extra })
const tool = (id, name, args, output) => ({ id, name, args, output, status: 'ok', startedAt: now - 9 * MIN, endedAt: now - 8 * MIN })
const messages = [
  { id: 'u1', role: 'user', text: '手机切后台再回来，经常要等十几秒才连上电脑，查一下原因并修掉。', timestamp: now - 10 * MIN },
  { id: 'a1', role: 'assistant', text: '先看重连逻辑。', timestamp: now - 9 * MIN, toolCalls: [tool('t1', 'read', { path: 'src/tunnel.ts' }, '…'), tool('t2', 'bash', { command: 'npm test' }, '14 项通过')] },
  { id: 'a2', role: 'assistant', text: '旧连接没有被判定为失效，新的握手一直在排队。\n\n## 改动\n\n1. 恢复前台时先探活，**超过 3 秒没回应就重建**。\n2. 重连间隔改成 1s → 2s → 4s，上限 15 秒。\n\n```ts\nconst wait = Math.min(15_000, 1_000 * 2 ** attempts)\nawait sleep(wait)\n```\n\n| 场景 | 改动前 | 改动后 |\n| --- | --- | --- |\n| 切后台 30 秒 | 12.4 s | 0.9 s |\n| 断网 10 秒 | 6.1 s | 1.3 s |', timestamp: now - 6 * MIN, elapsedMs: 218_000 },
  { id: 'u2', role: 'user', text: '可以，顺便把中继那条也看一下', timestamp: now - 3 * MIN },
  { id: 'a3', role: 'assistant', text: '中继用的是独立心跳，恢复前台时会立即补发，不受影响。', timestamp: now - 2 * MIN, elapsedMs: 21_000 }
]
const ok = (data) => ({ ok: true, data })
const handlers = {
  snapshot: async () => ({
    projects: [{ id: 'inkstone', name: 'inkstone', cwd: '/work/inkstone' }, { id: 'notes', name: '读书笔记', cwd: '/work/notes' }],
    sessions: [
      session('s-1', '修复切后台后重连慢', 'inkstone', 2 * MIN, { pinned: true }), session('s-2', '发布前检查', 'inkstone', 5 * MIN),
      session('s-3', '补断网恢复的用例', 'inkstone', 26 * MIN), session('s-4', '下载页改版', 'inkstone', 30 * 60 * MIN), session('s-5', '整理摘录', 'notes', 96 * 60 * MIN)
    ],
    unreadSessions: ['s-3'],
    agent: { runners: [], activeSessionId: 's-1' }
  }),
  history: async (sessionId) => ok({ sessionId, messages, total: messages.length, hasMore: false, state: { sessionId, isStreaming: false } }),
  models: async () => ok({ models: [model], current: model, thinking: { level: 'high', levels: ['off', 'low', 'high'] }, pending: false }),
  insight: async () => ok({ stats: { tokens: 184_230, cost: 1.86, toolCalls: 27, messages: 14, context: { percent: 46, tokens: 92_000, window: 200_000 } }, changes: { branch: 'main', added: 148, removed: 37, total: 1, truncated: false, files: [{ path: 'src/tunnel.ts', status: 'M', added: 148, removed: 37 }] } }),
  subagents: async () => ok({ runs: [] }),
  questions: async () => [{ id: 'q1', sessionId: 's-2', runId: 'r2', method: 'select', title: '先发哪个平台？', message: '', options: ['Windows', '安卓'], sensitive: false, deadline: now + 60 * MIN }],
  command: async () => ok({})
}

async function startHost() {
  const built = await build({
    stdin: {
      contents: `export { RemoteServer } from './src/main/remote-server'
export { RemoteDeviceStore } from './src/main/remote-devices'
export { DirectTunnelEndpoint } from './src/main/relay-bridge/direct'
export { TunnelSession } from './src/main/relay-bridge/tunnel'
export { generateKeyPair, toB64u } from './src/main/relay-bridge/crypto'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(process.cwd() + '/index.js');" }
  })
  const mods = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`)
  const devices = new mods.RemoteDeviceStore(await mkdtemp(join(tmpdir(), 'inkstone-ios-demo-')))
  const hostKey = await mods.generateKeyPair()
  const relayToken = 'ios-demo'
  // 只听本机回环、内容全是假的，任何设备来配对都放行
  const endpoint = new mods.DirectTunnelEndpoint((pipe) => new mods.TunnelSession(pipe, {
    hostKey,
    authenticate: async (key, name) => ({ ok: true, client: { id: `demo-${key.slice(0, 8)}`, key, name, kind: 'phone', addedAt: now, lastSeenAt: now, revokedAt: null, pairedAt: now, pendingUntil: null } }),
    target: () => ({ host: '127.0.0.1', port: PORT, relayToken }),
    onOpen: () => undefined,
    onClose: () => undefined
  }))
  const invite = { hostKey: mods.toB64u(hostKey.raw), code: 'ios-demo' }
  const server = new mods.RemoteServer({
    host: '127.0.0.1', port: PORT, devices, relayToken, handlers,
    tunnel: { upgrade: (req, socket, head) => endpoint.upgrade(req, socket, head), invite: async () => invite, inviteActive: () => true, stop: () => endpoint.stop() }
  })
  await server.start()
  return () => '#p=' + Buffer.from(JSON.stringify({
    v: 2, k: 'yan', m: 'phone', d: [`ws://127.0.0.1:${PORT}/remote/v1/tunnel`], s: invite.hostKey, c: invite.code, y: devices.startPairing().code, n: '书房的电脑'
  })).toString('base64url')
}

const run = promisify(execFile)
const simctl = async (...args) => (await run('xcrun', ['simctl', ...args], { maxBuffer: 1 << 26 })).stdout
const goto = (url) => `history.replaceState(null, '', ${JSON.stringify(url)});`
const shown = (testId) => `document.querySelector('[data-testid="${testId}"]')`
const whenShown = (testId, action) => `var timer = setInterval(function () { var el = ${shown(testId)}; if (el) { clearInterval(timer); ${action} } }, 300);`

// 托管机器快慢能差十倍，不按时间猜：页面画好了自己连一下这个端口报信，路径是「第几次启动/深浅色」。
// 用 WebSocket 是因为配对已经证明它在 App 里连得通；握手不用完成
const reports = new Set()
let state = ''
function listenReports() {
  const server = createServer((_req, res) => res.end())
  server.on('upgrade', (req, socket) => {
    const [path, query] = req.url.split('?')
    if (!query) reports.add(path)
    else if (path === `/${turn}`) state = decodeURIComponent(query)
    socket.destroy()
  })
  return new Promise((done) => server.listen(REPORT_PORT, '127.0.0.1', done))
}
// 不在前台的页面不跑动画帧，等到两帧说明画面真的出来了
const reportWhen = (turn, condition) => `(function () {
  var said = '';
  setInterval(function () {
    if (!(${condition})) return;
    var mode = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    if (mode === said) return;
    said = mode;
    requestAnimationFrame(function () { requestAnimationFrame(function () { new WebSocket('ws://127.0.0.1:${REPORT_PORT}/${turn}/' + mode); }); });
  }, 300);
  // 命令行看不到页面里的情况，隔几秒报一次，截图时打进日志。滚动记的是「位置/内容高/可视高」
  var scrolls = [];
  document.addEventListener('scroll', function (e) {
    var t = e.target;
    if (t === ${shown('remote-message-list')}) scrolls = scrolls.concat([t.scrollTop, t.scrollHeight, t.clientHeight].map(Math.round).join('/')).slice(-8);
  }, true);
  setInterval(function () {
    var el = document.activeElement, list = ${shown('remote-message-list')};
    new WebSocket('ws://127.0.0.1:${REPORT_PORT}/${turn}?' + encodeURIComponent([
      '窗口 ' + innerWidth + 'x' + innerHeight, '可视高 ' + Math.round(visualViewport.height), '页面焦点 ' + document.hasFocus(),
      '焦点在 ' + (el && (el.dataset.testid || el.tagName)), '离底 ' + (list ? Math.round(list.scrollHeight - list.scrollTop - list.clientHeight) : '-'),
      '滚动 ' + scrolls.join(' ')
    ].join('，')));
  }, 3000);
})();`
// 白屏：中间六成的像素行几乎全一样。文件大小分不出来，SE 的正常画面也很小
function isBlank(png) {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[png[25]]
  const stride = 1 + Math.ceil((width * channels * png[24]) / 8)
  const parts = []
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at)
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + length))
    at += length + 12
  }
  const raw = inflateSync(Buffer.concat(parts))
  const rows = new Set()
  for (let y = Math.floor(height * .2); y < height * .8; y++) rows.add(raw.toString('latin1', y * stride, (y + 1) * stride))
  return rows.size < 12
}
async function reported(turn, mode, limit) {
  const start = Date.now()
  while (!reports.has(`/${turn}/${mode}`)) {
    if (Date.now() - start > limit) return false
    await sleep(200)
  }
  return true
}
let turn = 0

async function shootDevice([type, prefix, landscape], app, out, pairLink, missing) {
  const list = JSON.parse(await simctl('list', 'devices', 'available', '-j')).devices
  // 同一型号可能装了几个系统版本，取最新的 iOS
  const runtime = Object.keys(list).filter((key) => key.includes('.iOS-') && list[key].some((d) => d.name === type))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
  if (!runtime) throw new Error(`没有可用的模拟器：${type}`)
  const id = list[runtime].find((d) => d.name === type).udid
  console.log(prefix, type, runtime.split('.').at(-1))
  await simctl('bootstatus', id, '-b')
  await simctl('status_bar', id, 'override', '--time', '9:41', '--batteryState', 'charged', '--batteryLevel', '100')
  // 开机后第一次切深色，状态栏文字偶尔不跟着变（每轮只有一台中招，之后都正常），先空切一次
  for (const mode of ['dark', 'light']) {
    await simctl('ui', id, 'appearance', mode)
    await sleep(5_000)
  }
  await simctl('install', id, app)

  let launchedAt = 0
  // 没等到也照样截一张，方便看停在哪
  const shoot = async (name, mode = 'light') => {
    const ready = await reported(turn, mode, 120_000)
    console.log(`${prefix}-${name}`, ready ? '画好' : '没等到', `${Math.round((Date.now() - launchedAt) / 1000)}s`)
    if (!ready) missing.push(`${prefix}-${name}`)
    // 页面说画好了，屏幕上可能还是旧画面（刚开机时能差十几秒）：连着两张一样、又不是白屏才算数
    const file = join(out, `${prefix}-${name}.png`)
    let last = null
    for (let tries = 1; tries <= 12; tries++) {
      await sleep(2_000)
      await simctl('io', id, 'screenshot', file)
      const png = await readFile(file)
      const blank = isBlank(png)
      if (!blank && (last?.equals(png) || tries >= 4)) break
      if (blank && tries === 12) missing.push(`${prefix}-${name}（白屏）`)
      last = png
    }
    console.log('  ', state)
  }
  const look = async (name) => {
    for (const mode of ['light', 'dark']) {
      await simctl('ui', id, 'appearance', mode)
      await shoot(`${name}-${mode}`, mode)
    }
    await simctl('ui', id, 'appearance', 'light')
  }
  const launch = async (script, condition, extra = {}) => {
    const env = { ...process.env, SIMCTL_CHILD_INKSTONE_DEMO_SCRIPT: script + reportWhen(++turn, condition), ...extra }
    launchedAt = Date.now()
    state = ''
    await run('xcrun', ['simctl', 'launch', '--terminate-running-process', id, BUNDLE_ID], { env })
  }

  // 冷启动录像：看启动画面到首屏之间闪不闪
  const pairPage = shown('remote-pair-submit')
  const video = spawn('xcrun', ['simctl', 'io', id, 'recordVideo', '--codec=h264', join(out, `${prefix}-0-launch.mp4`)], { stdio: ['ignore', 'pipe', 'pipe'] })
  const saved = new Promise((done) => video.once('exit', done))
  // 打出 Recording started 才真正开录
  await Promise.race([new Promise((done) => [video.stdout, video.stderr].forEach((pipe) => pipe.on('data', (text) => String(text).includes('started') && done()))), saved, sleep(60_000)])
  await launch('', pairPage)
  await reported(turn, 'light', 150_000)
  await sleep(2_000)
  video.kill('SIGINT')
  await Promise.race([saved, sleep(60_000)])

  await look('1-pair')
  // 宽屏没有单独的首页，直接就是侧栏加会话
  const turnShown = shown('remote-turn-meta')
  await launch(goto('/' + pairLink()) + whenShown('remote-pair-confirm', 'el.click();'), `${shown('remote-home-row')} || ${turnShown}`)
  await look('2-home')
  const chat = goto('/?session=s-1')
  await launch(chat, turnShown)
  await look('3-chat')
  // 刚启动时窗口可能还没拿到焦点，没弹起就重新聚焦
  const keyboardUp = 'innerHeight < screen.height * .8'
  const focus = `el.focus(); setInterval(function () { var box = ${shown('remote-composer-input')}; if (box && !(${keyboardUp})) { box.blur(); box.focus(); } }, 5000);`
  await launch(chat + whenShown('remote-composer-input', focus), `${turnShown} && ${keyboardUp}`)
  await shoot('4-keyboard')
  if (landscape) {
    // 系统浅色、App 里选深色：状态栏文字要变白
    const theme = (pref) => `localStorage.setItem('inkstone.remote.theme', '${pref}');`
    await launch(theme('dark') + chat, turnShown)
    await shoot('5-app-dark', 'dark')
    // 截图按竖屏的像素方向存，看的时候要自己转 90 度
    const atEnd = `(function (el) { return el.scrollHeight - el.scrollTop - el.clientHeight < 2; })(${shown('remote-message-list')})`
    await launch(theme('system') + chat, `${turnShown} && innerWidth > innerHeight && ${atEnd}`, { SIMCTL_CHILD_INKSTONE_DEMO_LANDSCAPE: '1' })
    await shoot('6-landscape')
  }
  await simctl('shutdown', id)
}

const [app, out] = process.argv.slice(2)
if (app === '--host') {
  console.log((await startHost())())
} else {
  if (!app || !out) throw new Error('用法：node scripts/ios-screenshots.mjs <App.app> <输出目录>')
  await mkdir(out, { recursive: true })
  const pairLink = await startHost()
  await listenReports()
  const missing = []
  for (const device of DEVICES) await shootDevice(device, app, out, pairLink, missing).catch((error) => { missing.push(device[0]); console.error(device[0], error) })
  await writeFile(join(out, '说明.txt'), `假数据截图，生成于 ${new Date(now).toISOString()}${missing.length ? `\n没拍到想要的画面：${missing.join('、')}` : ''}\n`)
  process.exit(missing.length ? 1 : 0)
}

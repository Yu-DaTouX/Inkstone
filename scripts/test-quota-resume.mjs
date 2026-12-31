import './lib/test-isolate.mjs'
import { mock } from 'node:test'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { importTestOutput } from './lib/test-bundle.mjs'
import { runSuite, deferred } from './lib/test-suite.mjs'

const reactCjs = createRequire(import.meta.url)('react')
const syncStore = reactCjs.useSyncExternalStore
reactCjs.useSyncExternalStore = (subscribe, get) => syncStore(subscribe, get, get)
const { createElement } = await import('react')
const { renderToStaticMarkup } = await import('react-dom/server')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const posix = (p) => p.replace(/\\/g, '/')

await runSuite(import.meta.url, async (ok, compile) => {
  const { QuotaResumes } = await compile('src/main/quota-resume.ts')
  const { quotaHoldUntil } = await compile('src/shared/quota-resume.ts')
  const entry = await readFile('src/main/index.ts', 'utf8')
  const switcher = entry.slice(entry.indexOf('async function switchSpareAccount('), entry.indexOf('const quotaHost = createQuotaHost('))
  const { follow } = await compile(null, { stdin: { loader: 'ts', resolveDir: process.cwd(), contents: `
    export async function follow(service, provider, notify) {
      const quotaHost = { service }, shuttingDown = false, codexNumber = () => 0
      const subagentService = { current: () => ({ quotaAccountChanged: notify }) }
      const switchToSpareAccount = async () => ({ key: 'current', label: 'current', switched: false })
      ${switcher}
      return switchSpareAccount(provider, { refreshFailed: true, failedKey: 'previous' })
    }
  ` } })
  const base = 1_800_000_000_000
  const provider = 'openai-codex-2-0123456789abcdef01234567'
  const target = (sessionId = 'a') => ({ sessionId, provider, errorAt: Date.now() })
  const tick = async ms => { mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: base })
  mock.method(performance, 'now', () => Date.now() - base)
  let service, disk = '', sent, checked, read, beforeClaim, failures
  const fresh = (used = 0, resetAt) => ({ provider, supported: true, checkedAt: Date.now(), windows: [{ id: '5h', used, total: 100, resetAt }] })
  const boot = (enabled = true, saved = '') => {
    service?.stop()
    sent = []; checked = []; failures = []
    read = () => fresh()
    beforeClaim = undefined
    service = new QuotaResumes({
      error: e => failures.push(e), save: json => { disk = json }, publish: () => {},
      isArchived: async () => false,
      quota: async p => { checked.push(p); return read() },
      resume: async (w, claim) => {
        await beforeClaim?.()
        if (claim()) {
          ok(!JSON.parse(disk).waits.some(x => x.sessionId === w.sessionId), '入队前已持久化消费等待')
          sent.push(w.sessionId)
          ok(!claim(), '同一调度不可重复提交')
        }
      }
    })
    service.start(saved, enabled)
    return service
  }
  try {
    boot()
    const reset = Date.now() + 120000
    read = () => fresh(100, reset)
    service.arm({ ...target(), text: 'secret', email: 's@example.org', access: 'secret' })
    service.arm(target('b'))
    await tick(0)
    ok(service.snapshot().length === 2 && checked.every(p => p === provider), '后台两会话独立登记，读取编号账号而非默认账号')
    ok(!disk.includes('secret') && !disk.includes('@') && !disk.includes('text'), '仅落盘白名单字段')
    boot(true, disk)
    await tick(0)
    ok(!sent.length && service.view('a').resetAt === reset, '重启后低读数不抢跑')
    service.suspend()
    await tick(180000)
    ok(!sent.length, '睡眠期间不发送')
    service.wake(); await tick(0)
    ok(sent.join() === 'a' && service.view('b'), '唤醒重新检查，只发第一个')
    await tick(9999); ok(sent.length === 1, '同时到点不并发')
    await tick(1); ok(sent.join() === 'a,b', '错峰后第二个会话正常发送')
    boot(true, disk); await tick(600000)
    ok(!sent.length && !service.snapshot().length, '再次重启不会重发')

    boot()
    const other = 'openai-codex-1-0123456789abcdef01234567'
    const otherReset = Date.now() + 60000, ownReset = Date.now() + 3600000
    read = () => fresh(100, ownReset)
    service.arm(target())
    await tick(0)
    await tick(65000)
    ok(!sent.length && service.view('a').resetAt === ownReset && checked.every(p => p !== other && p === provider),
      '两号用尽后只核验原绑定号，另一账号先恢复不触发换号或发送')
    read = () => fresh()
    await tick(ownReset - otherReset)
    ok(sent.join() === 'a', '原号重置且读数恢复后只续跑一次')

    const hour = 3600000
    const pair = (short, weekly, start) => [
      { id: '5h', used: short, total: 100, resetAt: start + 5 * hour },
      { id: 'week', used: weekly, total: 100, resetAt: start + 96 * hour }
    ]
    const after = Date.now()
    boot(true, JSON.stringify({ version: 1, waits: [{ ...target(), errorAt: after - 6 * hour, manual: false,
      armedAt: after - 6 * hour, resetAt: after - 60000, attempts: 0 }] }))
    read = () => ({ ...fresh(), windows: pair(0, 92, after) })
    await tick(0)
    ok(sent.join() === 'a', '五小时窗口已重置，本周 92% 不能再推迟 96 小时')
    for (const [short, week, hours] of [[99, 92, 5], [100, 100, 96], [0, 100, 96], [100, 92, 5]]) {
      boot(); service.arm(target())
      const start = Date.now(), windows = pair(short, week, start)
      read = () => ({ ...fresh(), windows })
      await tick(0)
      const expected = start + hours * hour
      ok(quotaHoldUntil(windows, start, 0) === expected && service.view('a').resetAt === expected && !sent.length,
        '报错时 5h/周 ' + short + '/' + week + '：核验期限 ' + hours + ' 小时')
      await tick(305000)
      ok(short === 99 ? sent.length === 1 : !sent.length && service.view('a').resetAt === expected,
        '新读数解除疑似滞后，不提前解除真正满额：' + short + '/' + week)
    }
    boot(); service.arm(target())
    const confirmed = Date.now() + 96 * hour
    read = () => ({ ...fresh(), windows: pair(0, 100, confirmed - 96 * hour) })
    await tick(0)
    boot(true, disk)
    read = () => fresh()
    await tick(305000)
    ok(!sent.length && service.view('a').resetAt === confirmed, '重启后一次偏低读数不能抹掉已确认用尽的周窗口')
    {
      const minute = 60000
      const full = until => () => ({ ...fresh(), windows: pair(0, 100, until - 96 * hour) })
      const low = (used = 1) => () => ({ ...fresh(), windows: pair(0, used, Date.now() + 72 * hour) })
      const confirm = async () => {
        boot(); service.arm(target())
        const until = Date.now() + 96 * hour
        read = full(until)
        await tick(0)
        return until
      }
      let until = await confirm()
      read = low()
      for (let i = 0; i < 9; i++) await tick(minute)
      ok(!sent.length && service.view('a').resetAt === until, '偏低读数不足十分钟不算提前重置')
      for (let i = 0; i < 3; i++) await tick(minute)
      ok(sent.join() === 'a', '连续十分钟低用量即认定提前重置，不等原定时间', JSON.stringify({ sent, wait: service.view('a') }))

      until = await confirm()
      read = low()
      for (let i = 0; i < 8; i++) await tick(minute)
      read = full(until); await tick(minute)
      read = low()
      for (let i = 0; i < 9; i++) await tick(minute)
      ok(!sent.length && service.view('a').resetAt === until, '中间再次满额就重新计时')

      until = await confirm()
      read = low(95)
      for (let i = 0; i < 20; i++) await tick(minute)
      ok(!sent.length && service.view('a').resetAt === until, '仍接近用满不算提前重置')

      until = await confirm()
      read = low()
      for (let i = 0; i < 8; i++) await tick(minute)
      service.suspend(); await tick(hour); service.wake(); await tick(0)
      ok(!sent.length && service.view('a').resetAt === until, '睡眠时间不计入连续低用量')

      until = await confirm()
      read = low()
      for (let i = 0; i < 12; i++) await tick(minute)
      ok(sent.length === 1, '提前尝试一次')
      service.exhausted('a', provider, Date.now())
      read = full(until); await tick(0)
      read = low()
      for (let i = 0; i < 30; i++) await tick(minute)
      ok(sent.length === 1 && service.view('a').resetAt === until, '提前尝试仍被拒后按原定时间等，不反复试')
      read = () => fresh(); await tick(until - Date.now()); await tick(minute)
      ok(sent.length === 2, '到原定时间照常续跑')
    }
    boot(false)
    ok(!service.arm(target()) && service.arm(target(), true), '开关关闭仅允许手动登记')
    boot(false, disk); await tick(305000)
    ok(sent.length === 1, '手动等待重启后仍有效')
    boot(); service.arm(target()); service.setEnabled(false); await tick(400000)
    ok(!sent.length && JSON.parse(disk).waits.length === 0, '关开关即清空磁盘及内存')
    for (const json of ['', 'bad', '{"version":1,"waits":[null,{},true]}', '{"version":2,"waits":[]}']) {
      ok(!boot(true, json).snapshot().length, '缺失、损坏、不同版本均忽略')
    }
    boot(); service.arm(target())
    let deadline = Date.now() + 600000
    read = () => fresh(99, deadline)
    await tick(0)
    ok(service.view('a').resetAt === deadline, '99% 滞后读数至少等到重置')
    deadline += 300000; await tick(60000)
    ok(service.view('a').resetAt === deadline, '服务商推迟重置')
    deadline = Date.now() + 90000; await tick(60000)
    ok(service.view('a').resetAt === deadline, '服务商提前重置')
    read = () => { throw new Error('offline') }; await tick(35000)
    read = () => ({ ...fresh(), staleError: 'stale' }); await tick(60000)
    read = () => ({ ...fresh(), windows: [] }); await tick(60000)
    read = () => fresh(100, deadline); await tick(60000)
    ok(!sent.length && failures.length === 1 && checked.length === 7, '断网、缓存、空窗口和重置后仍满时只轮询，不提前发送或忙等')
    read = () => fresh(); await tick(60000)
    ok(sent.length === 1, '拿到新鲜可用读数后发送')

    boot(); service.arm(target())
    read = () => ({ ...fresh(), checkedAt: Date.now() - 120000 })
    await tick(500000)
    ok(!sent.length, '系统时钟突变后，重置之后但已过期的读数不能用于投递')
    read = () => fresh()
    beforeClaim = () => mock.timers.setTime(Date.now() + 120000)
    await tick(60000)
    ok(!sent.length, '准备实例期间读数过期，需再次核验')
    beforeClaim = undefined; await tick(60000)
    ok(sent.length === 1, '重新查到可用读数再投递')

    boot(); service.arm(target())
    const stale = deferred()
    read = async () => { await stale.promise; return fresh() }
    await tick(305000); service.suspend(); service.wake()
    read = () => fresh(100, Date.now() + 300000)
    stale.release()
    await new Promise(resolve => setImmediate(resolve))
    await tick(0)
    ok(!sent.length && service.view('a')?.resetAt > Date.now(), '唤醒丢弃睡前在途的额度结果')

    for (const [label, invalidate] of [
      ['取消', () => service.cancel('a')], ['用户发送', () => service.cancel('a')],
      ['切供应商', () => service.observe('a', 'different', false)], ['其他入口已接手', () => service.observe('a', provider, true)],
      ['关闭', () => service.setEnabled(false)]
    ]) {
      boot(); service.arm(target())
      const gate = deferred(); beforeClaim = () => gate.promise
      await tick(305000); invalidate(); gate.release(); await tick(60000)
      ok(!sent.length && !service.view('a'), label + '与入队竞争，旧任务不得发送')
    }
    boot(); service.arm(target())
    const gate = deferred(); read = async () => { await gate.promise; return fresh() }
    await tick(305000); service.cancel('a'); service.arm(target()); gate.release(); await tick(0)
    ok(!sent.length && service.view('a'), '取消后重新登记，旧查询不能消费新等待')
    boot(); service.arm(target()); await tick(0)
    const until = service.view('a').resetAt
    mock.timers.setTime(Date.now() - 3600000); service.wake(); await tick(0)
    ok(!sent.length && service.view('a').resetAt === until, '系统时钟回拨不提前发送')
    mock.timers.setTime(until + 5000); service.wake(); await tick(0)
    ok(sent.length === 1, '时钟快进重新核验')
    boot()
    for (const minutes of [5, 10, 20]) {
      const now = Date.now()
      service.arm(target()); await tick(0)
      ok(service.view('a').resetAt === now + minutes * 60000, '连续失败退避 ' + minutes + ' 分钟')
      await tick(minutes * 60000 + 5000)
    }
    ok(sent.length === 3 && !service.arm(target()), '三次失败后停止自动续跑')

    // 手动换号：清 confirmed/resetAt 并立即复查；在途旧号结果不得写回；不复活已取消等待；不重复发送；只影响对应 provider
    {
      boot()
      const claude = 'anthropic'
      const sharedCodex = 'openai-codex'
      const pinned = 'openai-codex-1-0123456789abcdef01234567'
      const oldReset = Date.now() + 4 * hour
      const sharedCodexReset = Date.now() + 5 * hour
      const pinnedReset = Date.now() + 6 * hour
      let claudeFull = true
      let sharedCodexFull = true
      read = () => fresh()
      service?.stop()
      sent = []; checked = []; failures = []
      let claudeGate = null
      service = new QuotaResumes({
        error: e => failures.push(e), save: json => { disk = json }, publish: () => {},
        isArchived: async () => false,
        quota: async p => {
          checked.push(p)
          if (p === claude) {
            if (claudeGate) {
              const g = claudeGate
              claudeGate = null
              await g.promise
              return { provider: claude, supported: true, checkedAt: Date.now(), windows: [{ id: '5h', used: 100, total: 100, resetAt: oldReset }] }
            }
            return { provider: claude, supported: true, checkedAt: Date.now(), windows: [{ id: '5h', used: claudeFull ? 100 : 0, total: 100, resetAt: claudeFull ? oldReset : undefined }] }
          }
          if (p === sharedCodex) {
            return { provider: sharedCodex, supported: true, checkedAt: Date.now(), windows: [{ id: '5h', used: sharedCodexFull ? 100 : 0, total: 100, resetAt: sharedCodexFull ? sharedCodexReset : undefined }] }
          }
          return { provider: pinned, supported: true, checkedAt: Date.now(), windows: [{ id: '5h', used: 100, total: 100, resetAt: pinnedReset }] }
        },
        resume: async (w, claim) => {
          if (claim()) sent.push(w.sessionId)
        }
      })
      service.start('', true)
      const armedAt = Date.now()
      service.arm({ sessionId: 'c1', provider: claude, errorAt: armedAt })
      service.arm({ sessionId: 'c2', provider: claude, errorAt: armedAt })
      service.arm({ sessionId: 'o1', provider: sharedCodex, errorAt: armedAt })
      service.arm({ sessionId: 'p1', provider: pinned, errorAt: armedAt })
      await tick(0)
      ok(service.view('c1')?.resetAt === oldReset && service.view('o1')?.resetAt === sharedCodexReset && service.view('p1')?.resetAt === pinnedReset, '换号前按旧号确认的重置时间等待')
      service.cancel('c2')
      // 未指定 provider（undefined）不得清掉任何服务商的已确认重置时间
      await tick(360000)
      sharedCodexFull = false
      service.accountChanged(undefined)
      await tick(0)
      ok(!sent.length && service.view('c1')?.resetAt === oldReset && service.view('o1')?.resetAt === sharedCodexReset, 'accountChanged(undefined) 不得误清任何服务商的已确认重置时间', JSON.stringify({ sent, c1: service.view('c1'), o1: service.view('o1') }))
      // 另一个请求已换号；本次只是跟随现有账号，不应清掉此后才确认的满额窗口。
      const notified = []
      const follower = await follow(service, sharedCodex, async (provider, account) => notified.push([provider, account]))
      ok(notified.length === 1 && notified[0][0] === sharedCodex && notified[0][1] === follower, '跟随当前账号仍通知子代理')
      await tick(0)
      ok(follower?.switched === false && !sent.length && service.view('o1')?.resetAt === sharedCodexReset,
        '跟随当前账号不能让一次低读数提前续发', JSON.stringify({ sent, wait: service.view('o1') }))
      // 正在查旧号额度期间手动切换到有额度的新 Anthropic 账号：只影响 anthropic，不动 openai-codex 与固定编号槽位
      const firstGate = claudeGate = deferred()
      await tick(60000)
      claudeFull = false
      ok(typeof service.accountChanged === 'function', 'QuotaResumes 提供 accountChanged 方法')
      service.accountChanged(claude)
      firstGate.release()
      await new Promise(resolve => setImmediate(resolve))
      await tick(0)
      ok(sent.join() === 'c1', '换 Anthropic 号后只立即复查并续跑 anthropic，且不重复发送、不复活已取消的 c2', JSON.stringify({ sent, c1: service.view('c1'), c2: service.view('c2') }))
      ok(service.view('o1')?.resetAt === sharedCodexReset, '换 Anthropic 号不影响共享 openai-codex 已确认的重置时间', JSON.stringify(service.view('o1')))
      ok(service.view('p1')?.resetAt === pinnedReset, '换 Anthropic 号不影响固定编号 ChatGPT 槽位的已确认重置时间', JSON.stringify(service.view('p1')))
      ok(!service.view('c2'), '已取消的等待不会因换号复活')
      await tick(60000)
      ok(sent.join() === 'c1', '换号续跑后不会重复发送')

      // 指定 provider 时清 confirmed/resetAt 后，在途旧号返回不能写回旧 resetAt，新号检查生效
      const newReset = Date.now() + 2 * hour
      service.arm({ sessionId: 'c3', provider: claude, errorAt: Date.now() })
      claudeFull = true
      await tick(0)
      ok(service.view('c3')?.resetAt === oldReset, 'c3 先确认旧号 4h 重置时间')
      const oldPromise = claudeGate = deferred()
      await tick(60000)
      // 在途旧号请求尚未返回时换到新号
      const prevRead = oldReset
      service.accountChanged(claude)
      // 在新号查询返回前，旧号查询先回来，绝不能把旧号 4h 写回来
      oldPromise.release()
      await new Promise(resolve => setImmediate(resolve))
      ok(service.view('c3')?.resetAt !== prevRead, '在途旧账号检查结果不能写回已清空的 resetAt', JSON.stringify(service.view('c3')))
      claudeFull = false
      await tick(0)
      ok(service.view('c3')?.resetAt !== oldReset && service.view('c3')?.resetAt < newReset, '换号后按新账号重算，不再按旧号 4h 干等', JSON.stringify(service.view('c3')))
    }
  } finally {
    service?.stop(); mock.timers.reset(); mock.restoreAll()
  }

  // 渲染层：预览态等额度等待卡、取消、立即继续、切走守卫、失败提示、损坏/只读与并排窗口
  const prevGlobals = {
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    screen: globalThis.screen,
    getComputedStyle: globalThis.getComputedStyle,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame
  }
  const storage = new Map()
  globalThis.localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)) },
    removeItem: (k) => { storage.delete(String(k)) },
    clear: () => storage.clear(),
    key: () => null,
    length: 0
  }
  globalThis.window = globalThis
  globalThis.HTMLElement = class { focus() {} }
  globalThis.screen = { width: 1440, height: 900, angle: 0, orientation: { angle: 0, addEventListener() {}, removeEventListener() {} } }
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' })
  globalThis.window.addEventListener = () => undefined
  globalThis.window.removeEventListener = () => undefined
  globalThis.document = { readyState: 'complete', addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [], activeElement: null }
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
  if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN', userAgent: 'Node.js', clipboard: {} }, configurable: true })

  const presses = new Map()
  globalThis.__quotaTestPresses = presses
  await mkdir(join(ROOT, '.tmp'), { recursive: true })
  const dir = await mkdtemp(join(ROOT, '.tmp', 'quota-resume-ui-'))
  try {
    const entry = join(dir, 'entry.ts')
    await writeFile(
      entry,
      `export { ErrorCard } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/features/session/ErrorCard.tsx')))}\n` +
        `export { QuotaResumeNotice } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/features/session/QuotaResumeNotice.tsx')))}\n` +
        `export { TurnScopeContext } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/features/session/turn-scope.ts')))}\n` +
        `export { useStore } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/state/store.ts')))}\n` +
        `export { I18nProvider } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/i18n/index.tsx')))}\n`
    )
    const racPlugin = {
      name: 'rac-press-capture',
      setup(build) {
        build.onResolve({ filter: /^react-aria-components$/ }, (args) =>
          /[\\/]ui[\\/]Button\.tsx$/.test(args.importer) ? { path: 'rac-stub', namespace: 'rac-stub' } : undefined
        )
        build.onLoad({ filter: /.*/, namespace: 'rac-stub' }, () => ({
          loader: 'js',
          contents: `
            import { createElement } from 'react'
            export const composeRenderProps = (v, fn) => (typeof v === 'function' ? fn(v({})) : fn(v))
            export const Button = ({ onPress, isDisabled, children, ...rest }) => {
              if (rest['data-testid'] && typeof onPress === 'function') globalThis.__quotaTestPresses.set(rest['data-testid'], onPress)
              return createElement('button', { ...rest, disabled: isDisabled }, typeof children === 'function' ? children({}) : children)
            }
          `
        }))
      }
    }
    const ui = await importTestOutput({
      entryPoints: [entry],
      outfile: join(dir, 'bundle.mjs'),
      logLevel: 'silent',
      jsx: 'automatic',
      loader: { '.json': 'json', '.css': 'empty' },
      plugins: [racPlugin],
      external: ['react', 'react-dom', 'react-dom/server', 'react-aria-components', 'react-aria', 'react-stately', '@react-aria/*', '@react-stately/*', '@react-types/*', '@phosphor-icons/react', '@base-ui/react', '@base-ui/react/*']
    })

    const calls = { select: [], cancel: [], send: [] }
    let selectReply = async () => ({ ok: true, sessionId: 's1', runId: 'r1' })
    let cancelReply = async (id) => {
      const next = { ...(ui.useStore.getState().quotaResume ?? {}) }
      delete next[id]
      ui.useStore.setState({ quotaResume: Object.keys(next).length ? next : null })
      return true
    }
    let sendReply = async () => ({ ok: true })
    let runnerList = []
    globalThis.window.yan = {
      selectSession: async (arg) => { calls.select.push(arg); return selectReply(arg) },
      quotaResume: async (action, id, armedAt) => {
        if (action === 'cancel') { calls.cancel.push({ id, armedAt }); return cancelReply(id, armedAt) }
        return false
      },
      send: async (text, images, mode, expected) => { calls.send.push({ text, expected }); return sendReply(text, expected) },
      listRunners: async () => runnerList,
      listModels: async () => [],
      listCommands: async () => [],
      getState: async () => null,
      getMessages: async () => [],
      providerQuota: async () => ({ supported: true, windows: [] }),
      sources: { verifyFiles: async () => [] }
    }

    const waitForS1 = { sessionId: 's1', provider: 'openai-codex', errorAt: 1, armedAt: 100, resetAt: Date.now() + 600_000, manual: true, attempts: 0 }
    const quotaMessages = [
      { id: 'u1', role: 'user', text: '继续' },
      { id: 'a1', role: 'assistant', text: '', error: '额度已用完 原因：429 usage limit exceeded' }
    ]
    const setPreviewState = (over = {}) => {
      calls.select.length = 0; calls.cancel.length = 0; calls.send.length = 0
      runnerList = [{ id: 'r1', runId: 'r1', sessionId: 's1', sessionFile: 'C:/s/s1.jsonl', generation: 1, running: false }]
      ui.useStore.setState({
        ...ui.useStore.getInitialState(),
        session: null,
        peekedSessionId: 's1',
        peekedPath: 'C:/s/s1.jsonl',
        peekNote: null,
        pendingActivation: { sessionId: 's1', sessionFile: 'C:/s/s1.jsonl', cwd: 'C:/p', scope: 'global' },
        activeRunnerId: null,
        runners: [],
        messages: quotaMessages,
        quotaResume: { s1: waitForS1 },
        notices: [],
        ...over
      })
    }
    const renderCard = (props = {}, scope = null) => {
      presses.clear()
      const card = createElement(ui.ErrorCard, { sourceIds: ['a1'], error: quotaMessages[1].error, ...props })
      const body = scope ? createElement(ui.TurnScopeContext.Provider, { value: scope }, card) : card
      return renderToStaticMarkup(createElement(ui.I18nProvider, { lang: 'zh-CN' }, body))
    }

    // 1. 预览态显示等待卡片并可取消
    setPreviewState()
    const previewHtml = renderCard()
    ok(previewHtml.includes('data-testid="quota-resume-bar"') && presses.has('quota-resume-cancel') && presses.has('quota-resume-now'), '预览态切回正在等额度的会话应展示等待卡片与操作按钮')
    await presses.get('quota-resume-cancel')?.()
    ok(calls.cancel.length === 1 && calls.cancel[0].id === 's1' && !ui.useStore.getState().quotaResume, '预览态点击取消自动继续能取消主进程等待')

    // 2. 预览态点击「立即继续」能激活并发送
    setPreviewState()
    renderCard()
    await presses.get('quota-resume-now')?.()
    ok(calls.select.length === 1 && calls.cancel.length === 1 && calls.send.length === 1, '预览态点击「立即继续」应激活会话、取消等待并真正发送')

    // 激活预览期间旧等待已结束，同一会话的新等待不属于刚点击的卡片。
    setPreviewState()
    const entering = deferred()
    const activation = deferred()
    const previousSelect = selectReply
    selectReply = async () => { entering.release(); await activation.promise; return previousSelect() }
    renderCard()
    const oldPress = presses.get('quota-resume-now')()
    await entering.promise
    const newer = { ...waitForS1, armedAt: waitForS1.armedAt + 1 }
    ui.useStore.setState({ quotaResume: { s1: newer } })
    activation.release()
    await oldPress
    selectReply = previousSelect
    ok(!calls.cancel.some(c => c.armedAt === newer.armedAt) && !calls.send.length &&
      ui.useStore.getState().quotaResume?.s1?.armedAt === newer.armedAt,
      '旧卡片的立即继续不能取消同会话新一轮等待或发出续跑', JSON.stringify(calls))

    // 3. 取消等待成功后若会话已切走，绝不发送
    setPreviewState()
    const cancelGate = deferred()
    cancelReply = async (id) => {
      await cancelGate.promise
      const next = { ...(ui.useStore.getState().quotaResume ?? {}) }
      delete next[id]
      ui.useStore.setState({ quotaResume: Object.keys(next).length ? next : null })
      return true
    }
    renderCard()
    const switchedRun = presses.get('quota-resume-now')?.()
    await new Promise((r) => setTimeout(r, 10))
    ui.useStore.setState({ peekedSessionId: 's2', peekedPath: 'C:/s/s2.jsonl', session: { sessionId: 's2', sessionFile: 'C:/s/s2.jsonl' } })
    cancelGate.release()
    await switchedRun
    ok(calls.cancel.length === 1 && calls.send.length === 0, '取消等待成功后若会话已切走，不能把续跑消息发到新会话')

    // 4. 激活失败时不取消等待，且用户会看到错误提示
    cancelReply = async (id) => {
      const next = { ...(ui.useStore.getState().quotaResume ?? {}) }
      delete next[id]
      ui.useStore.setState({ quotaResume: Object.keys(next).length ? next : null })
      return true
    }
    selectReply = async () => ({ ok: false, error: '激活失败' })
    setPreviewState()
    renderCard()
    await presses.get('quota-resume-now')?.()
    ok(calls.cancel.length === 0 && calls.send.length === 0 && !!ui.useStore.getState().quotaResume?.s1 && ui.useStore.getState().notices.some((n) => n.type === 'error'), '激活失败时保留等待卡片并给出错误提示')

    // 5. 发送失败时用户有明确错误提示
    selectReply = async () => ({ ok: true, sessionId: 's1', runId: 'r1' })
    sendReply = async () => ({ ok: false, error: '发送被拒绝' })
    setPreviewState()
    renderCard()
    await presses.get('quota-resume-now')?.()
    ok(calls.send.length === 1 && ui.useStore.getState().notices.some((n) => n.type === 'error' && n.text.includes('发送被拒绝')), '发送失败时推送明确错误提示，不让用户毫不知情')

    // 6. 损坏头与只读会话不会变成可发送
    sendReply = async () => ({ ok: true })
    setPreviewState({ peekNote: { damaged: 'header', truncated: 0, total: 2 }, pendingActivation: null })
    const damagedHtml = renderCard({ readOnly: false })
    ok(!damagedHtml.includes('data-testid="quota-resume-bar"') && !damagedHtml.includes('data-testid="v3-error-retry"'), '损坏头会话不展示可发送的等待卡或重试按钮')

    const original = deferred()
    let reads = 0
    window.yan.attachments = { read: () => { reads++; return original.promise } }
    const active = id => ({
      session: { sessionId: id, sessionFile: 'C:/s/' + id + '.jsonl' },
      activeRunnerId: 'r-' + id, peekedSessionId: null, peekedPath: null, pendingActivation: null,
      runners: [{ id: 'r-' + id, runId: 'r-' + id, sessionId: id, generation: 1 }]
    })
    setPreviewState({
      ...active('s1'), quotaResume: null,
      messages: [
        { id: 'u1', role: 'user', text: '仅限会话一', images: [{ url: 'fixture:original', mimeType: 'image/png' }] },
        { id: 'a1', role: 'assistant', text: '', error: '503 Service Unavailable' }
      ]
    })
    renderCard({ error: '503 Service Unavailable' })
    presses.get('v3-error-retry')()
    ok(reads === 1, '点击重试开始读取会话一的历史图片')
    const other = active('s2')
    runnerList = other.runners
    ui.useStore.setState({ ...other, messages: [] })
    original.release({ ok: true, data: 'eA==', mimeType: 'image/png' })
    await new Promise(resolve => setImmediate(resolve))
    ok(!calls.send.some(c => c.expected?.sessionId === 's2'), '读图期间切会话不能把旧错误卡的重试发给新会话', JSON.stringify(calls.send))

    // 7. 桌面并排窗口：非焦点侧（readOnly + TurnScope）不串读焦点侧状态、不可发送；切到焦点侧预览态正常展示
    setPreviewState({
      session: { sessionId: 's-live', sessionFile: 'C:/s/live.jsonl', isAgentRunning: true },
      peekedSessionId: null,
      peekedPath: null,
      pendingActivation: null,
      messages: [{ id: 'u-live', role: 'user', text: 'live' }, { id: 'a-live', role: 'assistant', text: '' }],
      quotaResume: { s1: waitForS1, 's-live': { ...waitForS1, sessionId: 's-live' } }
    })
    const peerScope = {
      messages: quotaMessages,
      session: null,
      view: { sessionId: 's1', sessionFile: 'C:/s/s1.jsonl', key: 'C:/s/s1.jsonl' }
    }
    const peerHtml = renderCard({ readOnly: true }, peerScope)
    ok(peerHtml.includes('data-testid="v3-error-card"') && !peerHtml.includes('data-testid="quota-resume-bar"') && !peerHtml.includes('data-testid="v3-error-retry"'), '并排非焦点只读窗格按自身作用域展示错误卡且保持只读不可发送')
  } finally {
    delete globalThis.__quotaTestPresses
    Object.assign(globalThis, prevGlobals)
    await rm(dir, { recursive: true, force: true })
  }
})

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildApp, builtAppAge, connectCdp, holdProbe, isAlive, killTree, launchApp, storeHelpers } from './lib/app.mjs'
import { currentFile, debugDir, freePort, newRunDir, parseArgs, runsDir, sleep } from './lib/env.mjs'
import { FAKE_TRIGGERS, startFakeModel } from './lib/fake-model.mjs'
import { createSandbox, sandboxEnv, writeQuotaFixture } from './lib/sandbox.mjs'
import { importUserData } from './lib/user-data.mjs'
import { demoEnv, initializeDemo, prepareDemo } from './lib/demo.mjs'
import { applyNarrowPanels } from './lib/narrow-panels.mjs'
import { applyUserUi, composeComparison, listFrictionShots, measureUi, openFrictionSession, pickFrictionShot, readUserUi } from './lib/user-ui.mjs'
import { initializeCards, prepareCards } from './lib/card-gallery.mjs'
import { scenarioContext } from './lib/scenario-context.mjs'
import { describeSamples, pickSamples, samplePaths } from './lib/sessions.mjs'
import { cleanupInstanceWorktrees } from './lib/subagent-worktrees.mjs'

const scenariosDir = join(debugDir, 'scenarios')
const VALUE_FLAGS = new Set(['port', 'samples', 'repeat', 'count', 'min-mb', 'bucket', 'keep', 'user-days', 'friction', 'env'])

const HELP = `砚调试工具：npm run debug -- <命令> [参数]

隔离实例（数据全在 debug/runs/<时间>-<名字>/，不碰真实数据、不抢单实例锁；主目录与 AppData 指向运行目录下的 home/，
  不读真实的 ~/.agents/skills、~/.codex、~/.claude、gh、git 凭据与 ssh 密钥，PATH 去掉 adb，YAN_DEBUG_REAL_DEVICES=1 时保留真机）
  up [--demo] [--cards] [--dev] [--build] [--no-fake] [--no-quota] [--samples 1,2|all] [--user-data [--user-days 7]] [--user-ui] [--port N] [--default-widths]
      起一个隔离实例并保持前台运行，Ctrl+C 或 down 结束；左栏、右栏、会话栏默认都用最窄宽度
      --user-ui   界面镜像用户窗口：读用户 localStorage 副本（只取 yan: yan. inkstone. 开头的偏好，不含草稿），窗口最大化，栏宽按用户的，不套最窄宽度
      --dev       用 electron-vite dev（渲染端热更新），默认跑 out/ 构建版
      --build     先 electron-vite build
      --no-fake   不配置假模型（在实例里自己登录模型）
      --no-quota  不给假模型配演示额度（默认配一张 Max 额度卡）
      --env K=V[,K=V]  给应用进程加环境变量（父进程的 YAN_* 会被过滤，必须这样传），如 --env YAN_IMAGE_PROVIDER=mock,YAN_IMAGE_MOCK_DELAY_MS=15000
      --user-data 拷贝真实数据副本：最近 N 天会话、项目与标题等小文件、去密钥的模型列表；不拷凭据，关远程访问
      --samples   把 debug/data 里的大会话样本拷进实例
      --cards     预置三个会话「卡片·少字 / 正常 / 多字」，按顺序包含消息流里全部可静态注入的卡片
      --demo      一键准备 2 个演示项目、29 个 Git 提交、本地 origin、9 个有状态 PR 和示例会话
                  可组合 --user-data --no-fake；默认项目为演示仓库，不拷凭据、不访问真实远端
                  每次 up --demo 使用新运行目录即重置，旧演示数据保留；覆盖情况见 demo/coverage.json
                  例：node debug/cli.mjs up --demo --user-data --no-fake
                  假 gh 也进入实例终端 PATH；Git 只允许 file 协议，GitHub 演示 URL 仅重写到本地 origin
                  可选失败注入：YAN_DEBUG_GH_FAILURE=auth|forbidden|timeout（或 pr.merge:timeout），默认关闭
  ps                   看当前实例
  eval <表达式>        在当前实例渲染端求值；s 是 store 状态，如 eval "s.messages.length"
  shot [名字]          当前实例截图，存到它的运行目录
  ui-compare [--friction 记录目录名]  当前实例切到摩擦记录里的会话并截图，与用户窗口截图（friction/*/shot.png）拼成对比图
  down                 结束当前实例（连同子进程）

场景（自动起隔离实例 + 假模型，跑完自动关）
  scenario                           列出场景
  scenario <名字> [--repeat N] [--build] [--dev] [--user-data] [--user-ui] [--quota]
      --quota  同 up，给假模型配演示额度卡；场景可改写 box.quotaFixture 换额度状态
      结果写到 debug/runs/<时间>-<名字>/report.json，失败时退出码非 0

界面审查（真实数据副本 + 假模型，跑任意脚本，跑完自动关）
  node debug/review.mjs <脚本.mjs> <截图目录> [--demo] [--cards] [--no-user-data] [--days 7] [--timeout-min 8] [--real-model commandcode/<模型>] [--env KEY=VALUE]
      脚本导出 run(ctx)；ctx.live() 只在沙箱项目发消息；工具库 debug/lib/review-kit.mjs（对比度、控件、鼠标键盘、缩窗、连续截帧）
      --real-model 把本机 commandcode 凭据只放进实例环境变量，主会话与子代理都改用该真实模型

假模型
  fake [--port N]      单独起假模型（openai-responses 协议），打印 models.json 片段
${Object.entries(FAKE_TRIGGERS).map(([key, text]) => `      消息含 ${key.padEnd(9)} ${text}`).join('\n')}
      其他消息回“好的，收到。”

大会话样本（只读拷贝真实 ~/.pi/agent/sessions，存 debug/data/sessions，带 sha256 清单）
  samples                            列出样本
  samples pick [--count 3] [--min-mb 5] [--bucket 目录名]   按体积从大到小拷贝

清理
  clean [--keep 5]     删除 debug/runs 下较旧的运行目录（保留最近 N 个，正在运行的不删）
`

function readCurrent() {
  if (!existsSync(currentFile)) return null
  try {
    const current = JSON.parse(readFileSync(currentFile, 'utf8'))
    return isAlive(current.pid) ? current : null
  } catch { return null }
}

async function startInstance({ label, flags, samples = [], probe = holdProbe }) {
  if (flags.build) buildApp()
  else if (!flags.dev) {
    const age = builtAppAge()
    if (age === null) throw new Error('没有 out/ 构建产物：加 --build 或先 npm run build')
    if (age > 30 * 60 * 1000) console.log(`提示：out/ 构建产物是 ${Math.round(age / 60000)} 分钟前的，改过源码请加 --build`)
  }
  const fake = flags['no-fake'] ? null : await startFakeModel()
  const runDir = newRunDir(label)
  const box = createSandbox(runDir, { fakePort: fake?.port, samples, demo: !!flags.demo, anthropic: !!flags.anthropic })
  if (flags['user-data']) console.log('导入真实数据副本：' + JSON.stringify(importUserData(box, { days: flags['user-days'] ? Number(flags['user-days']) : 7 })))
  if (flags.demo) prepareDemo(box)
  if (flags.cards) prepareCards(box)
  if (fake && (label.startsWith('up') || flags.quota) && !flags['no-quota']) writeQuotaFixture(box, runDir)
  const cdpPort = flags.port ? Number(flags.port) : await freePort()
  const extraEnv = Object.fromEntries(String(flags.env === true ? '' : flags.env ?? '').split(',').filter((pair) => pair.includes('=')).map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]))
  const app = launchApp({ ...sandboxEnv(box, { fake: !!fake, cdpPort, probe }), ...demoEnv(box), ...extraEnv }, { dev: !!flags.dev })
  if (box.cards) {
    let cdp
    try {
      cdp = await connectCdp(cdpPort, { shotDir: runDir })
      await initializeCards(cdp, box)
    } catch (error) {
      writeFileSync(join(runDir, 'main.log'), app.log())
      stopInstance({ app, fake, runDir })
      throw error
    } finally { cdp?.close() }
  }
  if (box.demo) {
    let cdp
    try {
      cdp = await connectCdp(cdpPort, { shotDir: runDir })
      await initializeDemo(cdp, box)
    } catch (error) {
      writeFileSync(join(runDir, 'main.log'), app.log())
      stopInstance({ app, fake, runDir })
      throw error
    } finally { cdp?.close() }
  }
  return { fake, runDir, box, cdpPort, app }
}

function stopInstance({ app, fake, runDir }) {
  killTree(app.child.pid)
  fake?.server.close()
  if (runDir) cleanupRunWorktrees(runDir)
}

function cleanupRunWorktrees(runDir) {
  try {
    const { removed, skipped } = cleanupInstanceWorktrees(runDir)
    if (removed.length) console.log(`已按本实例的子代理记录清掉 ${removed.length} 个工作树`)
    for (const item of skipped) console.log(`未清理子代理工作树 ${item.worktree}：${item.reason}`)
  } catch (error) {
    console.log(`清理子代理工作树失败：${error?.message ?? error}`)
  }
}

async function waitStore(cdp) {
  const { until } = storeHelpers(cdp)
  if (!(await until('true', 30000, 50))) throw new Error('渲染端没有暴露 __yanStore')
  await until('s.conn === "ready"', 60000, 50)
}

async function cmdUp(flags) {
  const current = readCurrent()
  if (current) throw new Error(`已有实例在跑（pid ${current.pid}，${current.runDir}），先 down`)
  const samples = samplePaths(flags.samples)
  const instance = await startInstance({ label: flags.demo ? `up-demo-${Date.now()}` : flags.cards ? 'up-cards' : flags.dev ? 'up-dev' : 'up', flags, samples })
  if (flags['user-ui']) {
    const cdp = await connectCdp(instance.cdpPort, { shotDir: instance.runDir })
    try {
      await waitStore(cdp)
      const result = await applyUserUi(cdp, storeHelpers(cdp).until, readUserUi({ box: instance.box }))
      console.log('界面镜像用户窗口 ' + JSON.stringify(result))
    } finally { cdp.close() }
  } else if (!flags['default-widths']) {
    const cdp = await connectCdp(instance.cdpPort, { shotDir: instance.runDir })
    try {
      await waitStore(cdp)
      const { applied } = await applyNarrowPanels(cdp, storeHelpers(cdp).until)
      console.log('左右栏最窄 ' + JSON.stringify(applied))
    } finally { cdp.close() }
  }
  const info = { pid: instance.app.child.pid, cdpPort: instance.cdpPort, fakePort: instance.fake?.port ?? null, runDir: instance.runDir, project: instance.box.project, dev: !!flags.dev, ...(instance.box.demo ? { demo: { project: instance.box.demo.project, secondProject: instance.box.demo.second, origin: instance.box.demo.origin, ghState: instance.box.demo.stateFile, coverage: join(instance.box.demo.dir, 'coverage.json'), reset: 'down 后再次 up --demo 会创建全新演示目录；旧目录保留' } } : {}), startedAt: new Date().toISOString() }
  writeFileSync(currentFile, JSON.stringify(info, null, 2))
  console.log(JSON.stringify(info, null, 2))
  const logFile = join(instance.runDir, 'main.log')
  const flush = setInterval(() => writeFileSync(logFile, instance.app.log()), 2000)
  const stop = () => { stopInstance(instance); clearInterval(flush); writeFileSync(logFile, instance.app.log()) }
  process.on('SIGINT', () => { stop(); process.exit(0) })
  await new Promise((done) => instance.app.child.on('exit', done))
  stop()
  console.log('实例已退出，日志：' + logFile)
}

async function withCurrentCdp(fn) {
  const current = readCurrent()
  if (!current) throw new Error('没有正在运行的实例：先 npm run debug -- up')
  const cdp = await connectCdp(current.cdpPort, { shotDir: current.runDir, timeoutMs: 10000 })
  try { return await fn(cdp, current) } finally { cdp.close() }
}

async function cmdEval(expr) {
  if (!expr) throw new Error('用法：eval <表达式>')
  const value = await withCurrentCdp((cdp) => cdp.evaluate(`(async () => { const s = window.__yanStore?.getState(); return (${expr}) })()`))
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
}

async function cmdUiCompare(flags) {
  return withCurrentCdp(async (cdp, current) => {
    const { until } = storeHelpers(cdp)
    const viewport = await cdp.evaluate('[innerWidth, innerHeight]')
    const friction = typeof flags.friction === 'string' ? listFrictionShots().find((item) => item.name === flags.friction) : pickFrictionShot(viewport)
    if (!friction) throw new Error('没有可对比的摩擦记录截图')
    const opened = await openFrictionSession(cdp, until, friction.sessionId)
    const stamp = Date.now()
    const instanceShot = await cdp.shot(`ui-compare-${stamp}-instance`)
    const out = join(current.runDir, `ui-compare-${stamp}.png`)
    await composeComparison(cdp, { userShot: friction.shot, instanceShot, out })
    const measured = await measureUi(cdp)
    writeFileSync(join(current.runDir, `ui-compare-${stamp}.json`), JSON.stringify({ friction, opened, measured }, null, 2))
    return { out, friction: friction.name, frictionViewport: friction.viewport, opened, measured }
  })
}

function cmdDown() {
  const current = readCurrent()
  if (!current) { console.log('没有正在运行的实例'); return }
  killTree(current.pid)
  console.log(`已结束 pid ${current.pid}`)
  if (current.runDir) cleanupRunWorktrees(current.runDir)
}

function listScenarios() {
  return readdirSync(scenariosDir).filter((file) => file.endsWith('.mjs')).map((file) => basename(file, '.mjs'))
}

async function runScenarioOnce(name, flags) {
  const mod = await import(pathToFileURL(join(scenariosDir, `${name}.mjs`)).href)
  const need = mod.meta?.samples ?? 0
  const samples = need ? samplePaths('all').slice(0, need) : []
  if (samples.length < need) throw new Error(`场景 ${name} 需要 ${need} 个大会话样本：先 npm run debug -- samples pick`)
  const userUi = !!flags['user-ui'] || !!mod.meta?.userUi
  const instance = await startInstance({ label: name, flags: { ...flags, 'no-fake': false, demo: !!flags.demo || !!mod.meta?.demo, quota: !!flags.quota || !!mod.meta?.quota, anthropic: !!mod.meta?.anthropic, 'user-data': !!flags['user-data'] || !!mod.meta?.userData }, samples })
  const observation = mod.meta?.observation === true
  const report = { scenario: name, observation, startedAt: new Date().toISOString(), checks: [], timings: {}, log: [] }
  let cdp
  try {
    cdp = await connectCdp(instance.cdpPort, { shotDir: instance.runDir })
    await waitStore(cdp)
    if (userUi) report.userUi = await applyUserUi(cdp, storeHelpers(cdp).until, readUserUi({ box: instance.box }))
    await mod.default(scenarioContext({ cdp, fake: instance.fake, box: instance.box, runDir: instance.runDir, report }))
    const errors = cdp.events.filter((event) => event.method === 'Runtime.exceptionThrown' || (event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error'))
    report.consoleErrors = errors.map((event) => (event.params.exceptionDetails?.exception?.description ?? event.params.args?.map((arg) => arg.value ?? arg.description).join(' ') ?? '').slice(0, 300))
    report.checks.push({ name: '渲染端无异常', ok: report.consoleErrors.length === 0 })
  } catch (error) {
    report.fatal = String(error?.stack ?? error)
    console.log('FATAL', report.fatal)
    try { await cdp?.shot('fatal') } catch {}
  } finally {
    try { await cdp?.evaluate('window.__probeDone && window.__probeDone(1)') } catch {}
    cdp?.close()
    await sleep(800)
    report.mainLogTail = instance.app.log().slice(-4000)
    stopInstance(instance)
    writeFileSync(join(instance.runDir, 'report.json'), JSON.stringify(report, null, 2))
  }
  const failed = report.checks.filter((check) => !check.ok).map((check) => check.name)
  const ok = !report.fatal && failed.length === 0
  const verdict = observation ? (ok ? '观察完成（不计自动验收）' : '观察失败') : ok ? '通过' : '失败'
  console.log(`${verdict}  ${name}  ${instance.runDir}${failed.length ? `\n  失败项：${failed.join('；')}` : ''}`)
  return ok
}

async function cmdScenario(name, flags) {
  const all = listScenarios()
  if (!name) {
    for (const scenario of all) {
      const mod = await import(pathToFileURL(join(scenariosDir, `${scenario}.mjs`)).href)
      console.log(`${scenario.padEnd(22)} ${mod.meta?.observation ? '[观察] ' : ''}${mod.meta?.description ?? ''}`)
    }
    return true
  }
  if (!all.includes(name)) throw new Error(`没有场景 ${name}，可选：${all.join('、')}`)
  if (flags.build) { buildApp(); flags = { ...flags, build: false } }
  const repeat = Math.max(1, Number(flags.repeat ?? 1))
  const results = []
  for (let i = 0; i < repeat; i++) results.push(await runScenarioOnce(name, flags))
  if (repeat > 1) console.log(`${name}：${results.filter(Boolean).length}/${repeat} 通过`)
  return results.every(Boolean)
}

async function cmdFake(flags) {
  const fake = await startFakeModel(flags.port ? Number(flags.port) : 0)
  console.log(`假模型：http://127.0.0.1:${fake.port}/v1（Ctrl+C 结束）`)
  console.log(JSON.stringify({ providers: { fake: { baseUrl: `http://127.0.0.1:${fake.port}/v1`, api: 'openai-responses', apiKey: 'fake-key', models: [{ id: 'fake-model', name: 'Fake', input: ['text', 'image'], contextWindow: 400000, maxTokens: 32000 }] } } }, null, 2))
  let seen = 0
  setInterval(() => { while (seen < fake.requests.length) console.log('请求', JSON.stringify(fake.requests[seen++])) }, 300)
  await new Promise(() => {})
}

function cmdSamples(sub, flags) {
  if (sub === 'pick') {
    const { added, total } = pickSamples({ count: Number(flags.count ?? 3), minBytes: Number(flags['min-mb'] ?? 0) * 1e6, bucket: typeof flags.bucket === 'string' ? flags.bucket : undefined })
    console.log(`新拷贝 ${added.length} 个，共 ${total} 个样本`)
  }
  const lines = describeSamples()
  console.log(lines.length ? lines.join('\n') : '还没有样本：npm run debug -- samples pick')
}

function cmdClean(flags) {
  if (!existsSync(runsDir)) return
  const keep = Math.max(0, Number(flags.keep ?? 5))
  const current = readCurrent()
  const dirs = readdirSync(runsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().reverse()
  const removed = []
  for (const dir of dirs.slice(keep)) {
    const path = join(runsDir, dir)
    if (current && current.runDir === path) continue
    rmSync(path, { recursive: true, force: true })
    removed.push(dir)
  }
  console.log(removed.length ? `已删除 ${removed.length} 个运行目录` : '没有要删除的运行目录')
}

const { positional, flags } = parseArgs(process.argv.slice(2), VALUE_FLAGS)
const [command, ...rest] = positional
mkdirSync(runsDir, { recursive: true })
try {
  let ok = true
  if (!command || command === 'help' || flags.help) console.log(HELP)
  else if (command === 'up') await cmdUp(flags)
  else if (command === 'ps') console.log(JSON.stringify(readCurrent() ?? '没有正在运行的实例', null, 2))
  else if (command === 'eval') await cmdEval(rest.join(' '))
  else if (command === 'shot') console.log(await withCurrentCdp((cdp) => cdp.shot(rest[0] ?? `shot-${Date.now()}`)))
  else if (command === 'down') cmdDown()
  else if (command === 'ui-compare') console.log(JSON.stringify(await cmdUiCompare(flags), null, 2))
  else if (command === 'scenario') ok = await cmdScenario(rest[0], flags)
  else if (command === 'fake') await cmdFake(flags)
  else if (command === 'samples') cmdSamples(rest[0], flags)
  else if (command === 'clean') cmdClean(flags)
  else { console.log(HELP); ok = false }
  process.exit(ok ? 0 : 1)
} catch (error) {
  console.error(error?.message ?? error)
  process.exit(1)
}

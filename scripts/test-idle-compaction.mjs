import './lib/test-isolate.mjs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentTestBuildOptions } from './lib/agent-test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 记下启动环境和收到的命令；prepare 收到 release 文件里的结果才回
const FAKE_PI = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = import.meta.dirname
writeFileSync(join(dir, 'env.txt'), process.env.PI_COMPACTION_IDLE ?? 'unset')
let pending = false
const reply = (frame, data = {}, success = true) => process.stdout.write(JSON.stringify({ type: 'response', id: frame.id, command: frame.type, success, data, ...(success ? {} : { error: 'x' }) }) + '\\n')
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (part) => {
  buffer += part
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (!line.trim()) continue
    const frame = JSON.parse(line)
    appendFileSync(join(dir, 'commands.txt'), line + '\\n')
    if (frame.type === 'get_state') reply(frame, { sessionId: 's1', idleCompactionPending: pending })
    else if (frame.type === 'set_runtime_config') { pending = frame.compaction?.idle === true; reply(frame) }
    else if (frame.type === 'prepare_idle_compaction') {
      const timer = setInterval(() => {
        if (!existsSync(join(dir, 'release.txt'))) return
        clearInterval(timer)
        const status = readFileSync(join(dir, 'release.txt'), 'utf8')
        if (status !== 'error') pending = false
        reply(frame, { status }, status !== 'error')
      }, 10)
    } else reply(frame)
  }
})
process.stdin.on('end', () => process.exit(0))
`

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const { AgentController, ...settings } = await compileInline(
    "export { AgentController } from './src/main/agent'; export { getSettings, patchSettings, validateRendererSettingsPatch } from './src/main/settings'",
    agentTestBuildOptions
  )
  ok((await settings.getSettings()).idleCompaction === undefined, '默认开：不写进设置')
  await settings.patchSettings(settings.validateRendererSettingsPatch({ idleCompaction: false }))
  ok((await settings.getSettings()).idleCompaction === false, '关掉后保存')

  const launch = async (idleCompaction) => {
    await settings.patchSettings({ idleCompaction })
    const dir = await mkdtemp(join(tmpdir(), 'yan-idle-compaction-'))
    const piBin = join(dir, 'fake-pi.mjs')
    await writeFile(piBin, FAKE_PI)
    let pendingAtLastPush
    const agent = new AgentController({ cwd: dir, piBin, push: (msg) => { if (msg.ch === 'state') pendingAtLastPush = agent.idleCompactionPending() } })
    agent.maybeGenerateTitle = async () => null
    const started = await agent.start()
    ok(started.ok, '假 pi 启动成功', started.error)
    return {
      agent, pendingAtLastPush: () => pendingAtLastPush, env: () => readFile(join(dir, 'env.txt'), 'utf8'),
      release: (status) => writeFile(join(dir, 'release.txt'), status),
      sent: async (type) => (await readFile(join(dir, 'commands.txt'), 'utf8')).split('\n').filter((line) => line.includes(`"${type}"`)).length,
      close: async () => { await agent.stop().catch(() => undefined); await rm(dir, { recursive: true, force: true, maxRetries: 3 }) }
    }
  }

  const off = await launch(false)
  ok(await off.env() === '0', '开关关着时启动参数也关')
  ok(!off.agent.idleCompactionPending(), '关着时没有等着备摘要的会话')
  await off.close()

  const on = await launch(true)
  try {
    ok(await on.env() === '1', '默认随 pi 启动打开')
    await on.agent.prepareIdleCompaction()
    ok(await on.sent('prepare_idle_compaction') === 0, '没有等着备摘要时不去打扰 pi')

    await on.agent.setCompactionConfig({ idle: true })
    ok(on.agent.idleCompactionPending() && !on.agent.preparingIdleCompaction(), '改设置后马上知道 pi 报的状态')
    const first = on.agent.prepareIdleCompaction()
    const second = on.agent.prepareIdleCompaction()
    ok(first === second, '同时要两次只备一次')
    ok(on.agent.preparingIdleCompaction() && on.agent.idleCompactionPending(), '备的过程中一直算没备好')
    await on.release('ready')
    await first
    ok(await on.sent('prepare_idle_compaction') === 1 && !on.agent.idleCompactionPending(), '备好后不再等')
    ok(on.pendingAtLastPush() === false, '备好时推一次状态，宿主据此放开保持唤醒')

    await on.agent.setCompactionConfig({ idle: true })
    await on.release('error')
    await on.agent.prepareIdleCompaction()
    ok(!on.agent.idleCompactionPending() && on.pendingAtLastPush() === false, 'pi 回失败就不再拦着关进程')

    await on.agent.setCompactionConfig({ idle: true })
    await on.agent.setCompactionConfig({ idle: false })
    ok(!on.agent.idleCompactionPending(), '关掉开关后不再等')
  } finally {
    await on.close()
  }
})

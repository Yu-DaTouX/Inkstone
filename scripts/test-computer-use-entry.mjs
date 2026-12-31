import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'

const root = await mkdtemp(join(tmpdir(), 'yan-computer-use-'))
const originalEnv = { ...process.env }
let checks = 0
const ok = (condition, message, detail) => {
  assert.ok(condition, `${message}${detail === undefined ? '' : `: ${detail}`}`)
  checks++
}

try {
  const file = join(root, 'mcp-servers.json')
  process.env.YAN_MCP_SERVERS_FILE = file
  process.env.YAN_DATA_DIR = join(root, 'data')
  process.env.YAN_PI_DIR = join(root, 'pi')
  const mod = await importTestBundle({
  entryPoints: ['src/main/computer-use.ts'],
  packages: 'external'
})
  const { computerUseModeTightens, computerUseStopSync, refreshComputerUseEntry, disableComputerUse, computerUseStatus, COMPUTER_USE_SERVER_ID } = mod
  const read = async () => JSON.parse(await readFile(file, 'utf8'))
  const foreign = { id: 'my-own-server', command: 'node', args: ['own.js'], enabled: false }
  const ours = { id: COMPUTER_USE_SERVER_ID, command: 'uvx', args: ['stale'], enabled: false }
  await writeFile(file, JSON.stringify([foreign, ours], null, 2), 'utf8')

  {
    const updated = await refreshComputerUseEntry()
    ok(updated === true, '把旧驱动迁移到内置 Cua 入口')
    const servers = await read()
    const mine = servers.find((server) => server.id === COMPUTER_USE_SERVER_ID)
    ok(mine.command === 'inkstone:cua-driver' && !mine.args && !mine.env, '不再执行 uvx 或旧参数')
    ok(mine.enabled === false, '刷新不改变用户停用状态')
    ok(servers.some((server) => server.id === 'my-own-server'), '刷新不动其他 MCP 服务')
    ok((await refreshComputerUseEntry()) === false, '参数已是最新时不重复改写')
    ok(!await refreshComputerUseEntry('all'), '审批模式由宿主管理，无需切换 Python 配置')
  }

  {
    ok(computerUseModeTightens('all', 'danger') === true && computerUseModeTightens('all', 'ask') === true, '从全部自动批准调回需确认档算调低权限')
    ok(computerUseModeTightens('danger', 'all') === false && computerUseModeTightens('danger', 'danger') === false && computerUseModeTightens('all', 'all') === false, '放宽或没变都不算调低')
    const stop = computerUseStopSync('disabled')
    ok(stop.immediate === true && /关闭|turned off/.test(stop.cancelInFlight), '关闭电脑操作：立即同步并带清楚的提示')
    ok(computerUseStopSync('tightened').immediate === true && computerUseStopSync('tightened').cancelInFlight !== stop.cancelInFlight, '调低权限：立即同步并带另一条提示')
  }

  {
    const status = await computerUseStatus()
    ok(status.enabled === false, '停用的条目不算已启用')
    ok(status.supported === (process.platform === 'win32' && process.arch === 'x64'), '平台支持状态按当前平台报告')
  }

  {
    const result = await disableComputerUse()
    ok(result.ok, '停用电脑操作成功', result.error)
    const servers = await read()
    ok(!servers.some((server) => server.id === COMPUTER_USE_SERVER_ID), '停用移除砚自己的条目')
    ok(servers.some((server) => server.id === 'my-own-server'), '停用不动其他 MCP 服务')
  }

  {
    await writeFile(file, JSON.stringify({ servers: [{ id: COMPUTER_USE_SERVER_ID, command: 'uvx', args: ['stale'] }, foreign] }, null, 2), 'utf8')
    ok((await refreshComputerUseEntry()) === true, '对象形式的配置也能刷新')
    const document = await read()
    ok(Array.isArray(document.servers) && document.servers.length === 2, '对象形式保留结构与其他服务')
  }

  {
    await writeFile(file, JSON.stringify([foreign, { id: COMPUTER_USE_SERVER_ID }]))
    const { default: io } = await import('node:fs')
    const { syncBuiltinESMExports } = await import('node:module')
    const original = io.existsSync
    let injected = false
    io.existsSync = (candidate, ...args) => {
      if (!injected && candidate === file) {
        injected = true
        return false
      }
      return original(candidate, ...args)
    }
    syncBuiltinESMExports()
    try {
      await disableComputerUse()
    } finally {
      io.existsSync = original
      syncBuiltinESMExports()
    }
    ok((await read()).some(server => server.id === foreign.id), '探测 MCP 配置失败时关闭电脑操作不能覆盖其他服务')
  }

  // 测试下载驱动期间的开/关竞态（F-04）
  {
    await writeFile(file, JSON.stringify([foreign], null, 2), 'utf8')
    const driverQueue = []
    globalThis.__testEnsureCuaDriver = () =>
      new Promise((resolve, reject) => {
        driverQueue.push({ resolve, reject })
      })
    const stubPlugin = {
      name: 'stub-cua-install',
      setup(build) {
        build.onResolve({ filter: /cua-install$/ }, () => ({ path: 'stub-cua-install', namespace: 'stub' }))
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const ensureCuaDriver = () => globalThis.__testEnsureCuaDriver()',
          loader: 'js'
        }))
      }
    }
    const raced = await importTestBundle({
      entryPoints: ['src/main/computer-use.ts'],
      packages: 'external',
      plugins: [stubPlugin]
    })

    // 场景 1：开启下载驱动期间关闭，迟到的开启不能重新打开
    const pendingEnable = raced.enableComputerUse()
    await new Promise((r) => setTimeout(r, 10))
    ok(driverQueue.length === 1, '开启已进入驱动下载阶段')
    const offResult = await raced.disableComputerUse()
    ok(offResult.ok, '下载期间关闭成功')
    driverQueue.shift().resolve('cua-driver.exe')
    const staleResult = await pendingEnable
    ok(!staleResult.ok && staleResult.cancelled === true, '迟到的开启应被取消', JSON.stringify(staleResult))
    ok((await raced.computerUseStatus()).enabled === false, '关闭后不能被迟到的开启重新打开')

    // 场景 2：连续开 -> 关 -> 开，以最后一次开启为准（即使第一次下载后完成）
    const firstOn = raced.enableComputerUse()
    await new Promise((r) => setTimeout(r, 10))
    const midOff = raced.disableComputerUse()
    const secondOn = raced.enableComputerUse()
    await new Promise((r) => setTimeout(r, 10))
    ok(driverQueue.length === 2, '两次开启分别等待驱动准备')
    // 让第二次开启先完成，再让第一次迟到完成
    driverQueue[1].resolve('cua-driver.exe')
    const secondRes = await secondOn
    driverQueue[0].resolve('cua-driver.exe')
    const firstRes = await firstOn
    await midOff
    ok(secondRes.ok === true, '最后一次开启应生效', JSON.stringify(secondRes))
    ok(!firstRes.ok && firstRes.cancelled === true, '被覆盖的第一次开启应被取消', JSON.stringify(firstRes))
    ok((await raced.computerUseStatus()).enabled === true, '连续开-关-开最终保持开启')
    delete globalThis.__testEnsureCuaDriver
  }

  console.log(`computer-use-entry: ${checks} assertions passed (temp MCP file, no Process spawn)`)
} finally {
  for (const name of Object.keys(process.env)) if (!(name in originalEnv)) delete process.env[name]
  Object.assign(process.env, originalEnv)
  await rm(root, { recursive: true, force: true })
}

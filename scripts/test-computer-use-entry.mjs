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

  console.log(`computer-use-entry: ${checks} assertions passed (temp MCP file, no Process spawn)`)
} finally {
  for (const name of Object.keys(process.env)) if (!(name in originalEnv)) delete process.env[name]
  Object.assign(process.env, originalEnv)
  await rm(root, { recursive: true, force: true })
}

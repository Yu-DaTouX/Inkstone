import './lib/test-isolate.mjs'
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { migrateLegacyMcpServers, serializedWrite } = await compile(undefined, {
    stdin: { contents: "export * from './src/main/mcp/legacy-migration';export * from './src/main/mcp/write-queue';", resolveDir: process.cwd(), loader: 'ts' },
    packages: 'external'
  })
  const root = await mkdtemp(join(tmpdir(), 'inkstone-mcp-legacy-migration-'))
  const agentDir = join(root, 'agent')
  const projectA = join(root, 'project-a')
  const projectB = join(root, 'project-b')
  await mkdir(agentDir, { recursive: true })
  await mkdir(join(projectB, '.pi'), { recursive: true })
  const hostFile = join(root, 'mcp-servers.json')
  const globalPath = join(agentDir, 'mcp.json')
  const projects = [{ id: 'A', cwd: projectA }, { id: 'B', cwd: projectB }]
  const now = () => new Date('2026-11-28T12:00:00.000Z')
  const read = async (path) => JSON.parse(await readFile(path, 'utf8'))

  await writeFile(globalPath, JSON.stringify({ keep: 1, mcpServers: { codegraph: { command: 'codegraph', args: ['serve'] }, taken: { command: 'native' } } }))
  await writeFile(join(projectB, '.pi', 'mcp.json'), JSON.stringify({ mcpServers: { local: { command: 'x' } } }))
  await writeFile(hostFile, JSON.stringify([
    { id: 'windows-mcp', transport: 'stdio', command: 'uvx', args: ['windows-mcp'] },
    { id: 'blender', title: 'Blender', transport: 'stdio', command: 'node', args: ['bridge.mjs'], env: { PORT: 9876 }, effect: 'write', enabled: false, projectEnabled: { A: true, B: false, gone: false } },
    { id: 'docs', transport: 'http', url: 'https://docs.example/mcp', headers: { 'x-key': 'v' }, projectScope: 'B' },
    { id: 'orphan', transport: 'stdio', command: 'node', projectScope: 'missing' },
    { id: 'bad name', transport: 'stdio', command: 'node' },
    { id: 'taken', transport: 'stdio', command: 'legacy' },
    { id: 'codegraph', transport: 'stdio', command: 'node', enabled: false, ownedBy: 'inkstone', appHost: { at: 'x', natives: [] } },
    { id: 'secret', transport: 'http', url: 'https://secret.example/mcp', authRef: 'cred-1' },
    { id: 'broken', transport: 'stdio' }
  ]))

  const result = await migrateLegacyMcpServers({ hostFile, agentDir, projects, now })
  const global = await read(globalPath)
  const projectAConfig = await read(join(projectA, '.pi', 'mcp.json'))
  const projectBConfig = await read(join(projectB, '.pi', 'mcp.json'))
  const host = await read(hostFile)

  ok(JSON.stringify(global.mcpServers.blender) === JSON.stringify({ command: 'node', args: ['bridge.mjs'], env: { PORT: '9876' }, enabled: false }), '全局条目搬到 pi 全局配置：命令、参数、环境变量和关闭状态都带上，砚专用字段不带', JSON.stringify(global.mcpServers.blender))
  ok(global.keep === 1 && global.mcpServers.codegraph.command === 'codegraph' && global.mcpServers.taken.command === 'native', 'pi 原有内容和同名服务原样保留')
  ok(JSON.stringify(projectAConfig) === JSON.stringify({ mcpServers: { blender: { enabled: true } } }), '按项目开关写成该项目的覆盖项；不存在的项目忽略')
  ok(JSON.stringify(projectBConfig.mcpServers.docs) === JSON.stringify({ url: 'https://docs.example/mcp', headers: { 'x-key': 'v' } }) && projectBConfig.mcpServers.local.command === 'x' && !('blender' in projectBConfig.mcpServers), '项目范围的网络服务搬到该项目的 .pi/mcp.json；和全局状态相同的项目开关不写')
  ok(host.map((entry) => entry.id).join() === 'windows-mcp,orphan,bad name,taken,secret,broken', '只留下 windows-mcp 和搬不动的条目，旧的同名关闭副本被清掉', host.map((entry) => entry.id).join())
  ok(result.moved.map((item) => item.name).sort().join() === 'blender,docs' && result.dropped.join() === 'codegraph', '结果列出搬走与清掉的条目')
  const reasons = Object.fromEntries(result.kept.map((item) => [item.name, item.reason]))
  ok(reasons.orphan === 'project-missing' && reasons['bad name'] === 'invalid-name' && reasons.taken === 'name-conflict' && reasons.secret === 'auth-ref' && reasons.broken === 'invalid-entry', '搬不动的条目各有原因', JSON.stringify(reasons))
  const files = await readdir(root)
  ok(files.includes('mcp-servers.json.bak-inkstone-20261128T120000Z') && (await readdir(agentDir)).includes('mcp.json.bak-inkstone-20261128T120000Z'), '改写前给砚的旧配置和 pi 配置各留一份备份')
  ok(result.backups.length === 3, '新建的项目配置没有原文件，不做备份；改动的已有文件都有备份', JSON.stringify(result.backups))

  const again = await migrateLegacyMcpServers({ hostFile, agentDir, projects, now })
  ok(again.moved.length === 0 && again.dropped.length === 0 && again.backups.length === 0 && (await read(hostFile)).length === 6, '再跑一次不重复写入，也不新增备份')

  const objectHost = join(root, 'object-host.json')
  await writeFile(objectHost, JSON.stringify({ custom: 1, servers: [{ id: 'colab-mcp', transport: 'stdio', command: 'uvx', enabled: false }] }))
  const objectResult = await migrateLegacyMcpServers({ hostFile: objectHost, agentDir, projects, now })
  ok(objectResult.moved.length === 1 && JSON.stringify(await read(objectHost)) === JSON.stringify({ custom: 1, servers: [] }), '{ servers: [...] } 形状的旧配置保留其他顶层字段')

  const halfDone = join(root, 'half-done.json')
  await writeFile(halfDone, JSON.stringify([{ id: 'blender', transport: 'stdio', command: 'node', args: ['bridge.mjs'], env: { PORT: '9876' }, enabled: false }, { id: 'same', transport: 'stdio', command: 'same-cmd' }]))
  const sameAgent = join(root, 'same-agent')
  await mkdir(sameAgent, { recursive: true })
  await writeFile(join(sameAgent, 'mcp.json'), JSON.stringify({ mcpServers: { same: { command: 'same-cmd' } } }))
  const halfResult = await migrateLegacyMcpServers({ hostFile: halfDone, agentDir: sameAgent, projects, now })
  ok(halfResult.dropped.includes('same') && (await read(halfDone)).every((entry) => entry.id !== 'same'), '上次写了一半：pi 里已有完全相同的条目时直接清掉旧条目，不算冲突')

  const racing = join(root, 'racing.json')
  await writeFile(racing, JSON.stringify([{ id: 'windows-mcp', transport: 'stdio', command: 'uvx', args: ['old'] }, { id: 'race', transport: 'stdio', command: 'node' }]))
  const raceAgent = join(root, 'race-agent')
  const order = []
  const competing = serializedWrite(async () => { order.push('other-start'); await new Promise((done) => setTimeout(done, 30)); await writeFile(racing, JSON.stringify([{ id: 'windows-mcp', transport: 'stdio', command: 'uvx', args: ['new'] }, { id: 'race', transport: 'stdio', command: 'node' }])); order.push('other-end') })
  const raced = await migrateLegacyMcpServers({ hostFile: racing, agentDir: raceAgent, projects, now })
  await competing
  const after = await read(racing)
  ok(raced.moved[0]?.name === 'race' && after.length === 1 && after[0].args[0] === 'new', '和同一队列里的其他写入排队，不覆盖对方的改动', JSON.stringify(after))

  const missing = await migrateLegacyMcpServers({ hostFile: join(root, 'none.json'), agentDir, projects, now })
  ok(missing.moved.length === 0 && missing.kept.length === 0, '没有旧配置文件时什么也不做')

  const badNative = join(root, 'bad-agent')
  await mkdir(badNative, { recursive: true })
  await writeFile(join(badNative, 'mcp.json'), '{ not json')
  const badHost = join(root, 'bad-host.json')
  const badHostText = JSON.stringify([{ id: 'kept', transport: 'stdio', command: 'node' }])
  await writeFile(badHost, badHostText)
  const badResult = await migrateLegacyMcpServers({ hostFile: badHost, agentDir: badNative, projects, now })
  ok(badResult.kept[0]?.reason === 'native-config-invalid' && await readFile(badHost, 'utf8') === badHostText && await readFile(join(badNative, 'mcp.json'), 'utf8') === '{ not json', 'pi 配置损坏时两边都不改')
})

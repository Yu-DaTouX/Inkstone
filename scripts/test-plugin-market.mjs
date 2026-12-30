import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { mkdtemp, mkdir, readdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(data) {
  let crc = 0xffffffff
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function zipArchive(files) {
  const locals = []
  const directory = []
  let offset = 0
  for (const [name, body] of files) {
    const data = Buffer.from(body)
    const nameBytes = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x0021, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, nameBytes, data)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(0x0800, 8)
    header.writeUInt16LE(0, 10)
    header.writeUInt16LE(0, 12)
    header.writeUInt16LE(0x0021, 14)
    header.writeUInt32LE(crc, 16)
    header.writeUInt32LE(data.length, 20)
    header.writeUInt32LE(data.length, 24)
    header.writeUInt16LE(nameBytes.length, 28)
    header.writeUInt32LE(offset, 42)
    directory.push(header, nameBytes)
    offset += 30 + nameBytes.length + data.length
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, central, end])
}

function pinFor(body, version = '0.1.0') {
  const bytes = Buffer.from(body)
  return { version, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }
}

function pluginFiles() {
  return {
    'package.json': JSON.stringify({ name: 'inkstone-minecraft-plugin', version: '0.1.0' }),
    'mcp/server.ts': 'server',
    'skills/inkstone-fabric-dev/SKILL.md': 'skill',
    'templates/fabric/a.txt': 't',
    'templates/java/write-argfile.ps1': 'native-encoding-helper',
    'src/core/dev/runner.ts': 'r',
    'companion-mod/build/libs/inkstone-companion-0.1.0.jar': 'jar',
    'companion-mod/build/classes/A.class': 'class',
    'companion-mod/.gradle/cache.bin': 'cache',
    'companion-mod/mc26/build/libs/inkstone-companion-mc26-0.1.0.jar': 'jar26',
    'companion-mod/mc26/run/options.txt': 'run',
    'companion-mod/core/src/Main.java': 'java',
    'node_modules/x/index.js': 'nm'
  }
}

async function runDownloadRankTests(ok) {
  await build({ entryPoints: ['src/main/market/npm-downloads.ts'], outfile: 'out/test/npm-downloads.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const { searchPiPackagesByDownloads } = await import(pathToFileURL('out/test/plugin-market.mjs').href)
  const { npmMonthlyDownloads, npmPackageOfCommand } = await import(pathToFileURL('out/test/npm-downloads.mjs').href)

  // 相关度顺序里第 n 个包的下载量故意打乱，第二个千条块整体更低
  const monthly = n => n < 1000 ? 100_000 + (n * 7919) % 1000 : 1100 - n
  const total = 1030
  let calls = 0, failFrom = -1
  const registry = async url => {
    calls++
    const from = Number(url.searchParams.get('from')), size = Number(url.searchParams.get('size'))
    if (from === failFrom) return new Response('', { status: 503 })
    return Response.json({ total, objects: Array.from({ length: Math.max(0, Math.min(size, total - from)) }, (_, i) => ({
      package: { name: `pi-n${from + i}`, keywords: ['pi-package'], version: '1.0.0' }, downloads: { monthly: monthly(from + i), weekly: 1 } })) })
  }
  const all = []
  for (let offset = 0; offset < total; offset += 24) all.push(...(await searchPiPackagesByDownloads('', offset, registry)).entries)
  ok(all.length === total && new Set(all.map(e => e.name)).size === total, '按下载量翻页：跨千条块不漏不重')
  ok(all.every((e, i) => i === 0 || all[i - 1].downloads >= e.downloads), '按下载量翻页：整体从高到低')
  ok(calls === 8, `按下载量翻页：同一批结果只取一次（请求 ${calls} 次）`)
  const filtered = async url => {
    const page = await (await registry(url)).json()
    if (Number(url.searchParams.get('from')) === 0) {
      for (const item of page.objects.slice(0, 20)) item.package.keywords = []
      for (const item of page.objects.slice(20, 40)) item.package.name = 'pi-n40'
    }
    return Response.json(page)
  }
  const tail = await searchPiPackagesByDownloads('', 960, filtered)
  const last = await searchPiPackagesByDownloads('', 984, filtered)
  const namesAtEnd = [...tail.entries, ...last.entries].map(e => e.name)
  ok(tail.entries.length === 24 && last.total === 990 && namesAtEnd.length === 30 && namesAtEnd.every((n, i) => n === 'pi-n' + (1000 + i)), '首块含无效包或重复包：跨块按有效条数补齐，不跳过下一块开头', JSON.stringify(namesAtEnd))
  failFrom = 500
  const flaky = async url => registry(url)
  const partial = await searchPiPackagesByDownloads('', 0, flaky)
  failFrom = -1
  const again = await searchPiPackagesByDownloads('', 0, flaky)
  ok(partial.ok && partial.entries.length === 24 && again.entries[0].downloads === 100_999, '个别页失败：先给其余结果，下次重取')
  const loose = async url => Response.json({ total: 16000, objects: Number(url.searchParams.get('from')) ? [] : [
    { package: { name: 'pi-popular', keywords: ['pi-package'], description: 'Unrelated' }, downloads: { monthly: 900 } },
    { package: { name: 'pi-web', keywords: ['pi-package', 'browser'], description: 'Fast' }, downloads: { monthly: 5 } },
    { package: { name: 'pi-browser', keywords: ['pi-package'], description: 'Drives Chrome' }, downloads: { monthly: 50 } }
  ] })
  const found = await searchPiPackagesByDownloads('Browser', 0, loose)
  ok(found.total === 2 && found.entries.map(e => e.name).join() === 'pi-browser,pi-web', '关键词搜索：热门但无关的包不混进来')
  ok((await searchPiPackagesByDownloads('浏览器', 0, loose)).entries[0].name === 'pi-popular', '关键词一个都没命中：沿用 npm 的顺序')
  ok(!(await searchPiPackagesByDownloads('', 0, async () => new Response('', { status: 503 }))).ok, '按下载量：首页失败返回错误')

  ok(npmPackageOfCommand('npx', ['-y', '@playwright/mcp@latest']) === '@playwright/mcp' && npmPackageOfCommand('npx', ['-y', 'docker-mcp']) === 'docker-mcp' &&
    npmPackageOfCommand('uvx', ['mcp-server-fetch']) === undefined && npmPackageOfCommand('npx', ['-y', '../x']) === undefined, '从 npx 命令取 npm 包名')
  const asked = []
  const counts = async url => {
    asked.push(url)
    const names = url.split('/last-month/')[1].split(',')
    if (names[0] === '@s/gone') return new Response('{}', { status: 404 })
    if (names[0] === '@s/limited') return new Response('', { status: 429 })
    if (names[0] === '@s/slow') await new Promise(done => setTimeout(done, 80))
    return Response.json(names.length === 1 ? { downloads: 7 } : Object.fromEntries(names.map(n => [n, n === 'none' ? null : { downloads: 5 }])))
  }
  const names = ['a', 'b', 'none', '@s/one', '@s/gone', '@s/limited']
  const got = await npmMonthlyDownloads(names, counts)
  ok(got.size === 3 && got.get('a') === 5 && got.get('@s/one') === 7 && asked.filter(u => u.includes(',')).length === 1 && !asked.some(u => u.includes(',') && u.includes('@')), '下载量：普通包批量查，带作用域的逐个查')
  asked.length = 0
  await npmMonthlyDownloads(names, counts)
  ok(asked.length === 1 && asked[0].endsWith('@s/limited'), '下载量：查到和确认没有的都进缓存，被限流的下次重试')
  ok((await npmMonthlyDownloads(['@s/slow'], counts, 10)).size === 0, '下载量：超时先返回，不拖住列表')
  await new Promise(done => setTimeout(done, 120))
  ok((await npmMonthlyDownloads(['@s/slow'], counts, 10)).get('@s/slow') === 7, '下载量：超时后查到的下次可用')
}

export async function runPluginMarketTests(ok) {
  await build({ entryPoints: ['src/main/plugin-market.ts'], outfile: 'out/test/plugin-market.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const { searchPiPackages, exportHermesPlugin, HERMES_PLUGIN_FILES } = await import(pathToFileURL('out/test/plugin-market.mjs').href)
  let requested
  const response = await searchPiPackages('browser', 24, async url => {
    requested = url
    return Response.json({ total: 45, objects: [
      { package: { name: '@fixture/pi-browser', keywords: ['pi-package'], version: '1.2.3', publisher: { username: 'fixture' }, description: 'Browser tools',
        links: { repository: 'git+https://github.com/fixture/pi-browser.git', homepage: 'javascript:alert(1)' } } },
      { package: { name: 'pi-unsafe-link', keywords: ['pi-package'], version: '0.1.0', links: { homepage: 'http://example.com' } } },
      { package: { name: 'unrelated', keywords: [] } },
      { package: { name: 'invalid;command', keywords: ['pi-package'] } }
    ] })
  })
  ok(requested.origin === 'https://registry.npmjs.org' && requested.searchParams.get('text') === 'keywords:pi-package browser' && requested.searchParams.get('from') === '24', '目录查询固定 npm 来源并正确分页')
  ok(response.ok && response.entries.length === 2 && response.entries[0].source === 'npm:@fixture/pi-browser', '只收录有效 pi 包，安装来源不接受元数据命令')
  ok(response.entries[0].npmUrl === 'https://www.npmjs.com/package/@fixture/pi-browser' && response.entries[0].homepage === 'https://github.com/fixture/pi-browser', '原链接：npm 页面与 https 仓库地址')
  ok(response.entries[1].homepage === undefined, '非 https 主页不展示')
  ok(!(await searchPiPackages('', 0, async () => new Response('', { status: 503 }))).ok, '目录失败明确返回错误')
  await runDownloadRankTests(ok)
  ok(!(await searchPiPackages('', 0, async () => Response.json({ objects: 'bad', total: 1 }))).ok, '拒绝无效目录格式')
  ok(!(await searchPiPackages('', 0, async () => new Response('x'.repeat(1024 * 1024 + 1)))).ok, '目录响应限制大小')
  await withTestDir('inkstone-market-', async (temp) => {
    const source = join(temp, 'source'), destination = join(temp, 'download')
    await mkdir(source); await mkdir(destination)
    for (const name of HERMES_PLUGIN_FILES) await writeFile(join(source, name), 'fixture:' + name)
    const target = await exportHermesPlugin(source, destination)
    ok((await readFile(join(target, 'approvals.py'), 'utf8')) === 'fixture:approvals.py', '导出包含用户批准模块与实际文件')
    let rejected = false
    try { await exportHermesPlugin(source, destination) } catch { rejected = true }
    ok(rejected && (await readFile(join(target, 'plugin.yaml'), 'utf8')) === 'fixture:plugin.yaml', '已有插件目录拒绝覆盖且保留文件')
  })
  const { addCodegraphMcp } = await import(pathToFileURL('out/test/plugin-market.mjs').href)
  const agentDir = await mkdtemp(join(tmpdir(), 'inkstone-codegraph-'))
  try {
    const present = async () => true
    const missing = await addCodegraphMcp(agentDir, async () => false)
    ok(!missing.ok && /npm i -g @colbymchenry\/codegraph/.test(missing.error) && !(await readFile(join(agentDir, 'mcp.json'), 'utf8').catch(() => null)), '未装 CLI 时给出安装命令且不写配置')
    await writeFile(join(agentDir, 'mcp.json'), JSON.stringify({ autoEnableCodemode: true, mcpServers: { other: { command: 'x' } } }))
    const added = await addCodegraphMcp(agentDir, present)
    const doc = JSON.parse(await readFile(join(agentDir, 'mcp.json'), 'utf8'))
    ok(added.ok && !added.existed && doc.mcpServers.codegraph.command === 'codegraph' && doc.mcpServers.codegraph.args.join(' ') === 'serve --mcp', '写入 pi 原生 mcp.json 的 codegraph serve --mcp')
    ok(doc.mcpServers.other.command === 'x' && doc.autoEnableCodemode === true, '保留已有服务与其他字段')
    const again = await addCodegraphMcp(agentDir, present)
    ok(again.ok && again.existed, '已有同名服务时不覆盖')
    await writeFile(join(agentDir, 'mcp.json'), '{bad')
    const bad = await addCodegraphMcp(agentDir, present)
    ok(!bad.ok && (await readFile(join(agentDir, 'mcp.json'), 'utf8')) === '{bad', '坏 JSON 拒绝改写')
  } finally { await rm(agentDir, { recursive: true, force: true }) }
  await build({ entryPoints: ['src/main/minecraft-plugin.ts'], outfile: 'out/test/minecraft-plugin.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const mc = await import(pathToFileURL('out/test/minecraft-plugin.mjs').href)
  await withTestDir('inkstone-mc-plugin-', async (mcRoot) => {
    const agentDir = join(mcRoot, 'agent')
    const paths = { pluginDir: join(mcRoot, 'yan', 'plugins', 'inkstone-minecraft'), skillsDir: join(mcRoot, 'yan', 'skills'), agentDir, runtime: 'C:/Inkstone/Inkstone.exe', tempDir: join(mcRoot, 'yan', 'tmp') }
    const archive = zipArchive(Object.entries(pluginFiles()))
    const seen = []
    const serve = (body, status = 200, headers = {}) => async (url) => {
      seen.push(url)
      return new Response(body, { status, headers })
    }
    const install = (body, status = 200, headers = {}, version) => mc.installMinecraftPlugin(paths, { fetch: serve(body, status, headers), pin: pinFor(body, version) })
    const has = (name) => readFile(join(paths.pluginDir, name), 'utf8').then(() => true, () => false)
    await mkdir(agentDir, { recursive: true })
    await writeFile(join(agentDir, 'mcp.json'), JSON.stringify({ keep: 1, mcpServers: { codegraph: { command: 'codegraph' } } }))
    const before = await mc.minecraftPluginStatus(paths)
    ok(!before.installed && !before.configured && !before.conflict && !before.skill && before.installedVersion === undefined, 'Minecraft 插件：安装前没有目录、登记、技能与版本')
    const installed = await install(archive)
    const doc = JSON.parse(await readFile(join(agentDir, 'mcp.json'), 'utf8'))
    const entry = doc.mcpServers['inkstone-minecraft']
    ok(seen.length === 1 && seen[0] === 'https://github.com/Yu-DaTouX/inkstone-minecraft-plugin/releases/download/v0.1.0/inkstone-minecraft-plugin.zip', 'Minecraft 插件：只从固定版本的发布资产地址下载')
    ok(installed.ok && installed.status.installed && installed.status.configured && installed.status.skill, 'Minecraft 插件：下载解压后登记 MCP 并装好技能')
    ok(installed.status.installedVersion === '0.1.0', 'Minecraft 插件：状态带已装版本')
    ok(entry.command === paths.runtime && entry.env.ELECTRON_RUN_AS_NODE === '1' && entry.args.at(-1) === join(paths.pluginDir, 'mcp', 'server.ts'), 'Minecraft 插件：用砚自带运行时启动解压后的服务')
    ok(doc.keep === 1 && doc.mcpServers.codegraph.command === 'codegraph', 'Minecraft 插件：保留 mcp.json 其他内容')
    ok(await has('companion-mod/build/libs/inkstone-companion-0.1.0.jar') && await has('companion-mod/mc26/build/libs/inkstone-companion-mc26-0.1.0.jar') && await has('companion-mod/core/src/Main.java'), 'Minecraft 插件：带上伴随 mod 源码与预编译 jar')
    ok(await has('templates/java/write-argfile.ps1'), 'Minecraft 插件：带上 Windows Java 参数文件编码助手')
    ok(!(await has('companion-mod/build/classes/A.class')) && !(await has('companion-mod/.gradle/cache.bin')) && !(await has('companion-mod/mc26/run/options.txt')) && !(await has('node_modules/x/index.js')), 'Minecraft 插件：不复制构建中间产物、运行目录与依赖')
    ok((await readdir(paths.tempDir)).length === 0, 'Minecraft 插件：装完清理临时目录')
    doc.mcpServers['inkstone-minecraft'].enabled = false
    await writeFile(join(agentDir, 'mcp.json'), JSON.stringify(doc))
    ok(await mc.refreshMinecraftPlugin(paths) === 'updated' && !(await mc.minecraftPluginStatus(paths)).skill, '启动修复旧版已停用但技能仍在的安装')
    ok((await mc.setMinecraftEnabled(paths, true)).status.skill, '旧版重新启用会恢复技能')
    ok(!(await mc.setMinecraftEnabled(paths, false)).status.skill, '旧版总开关关闭移除技能')
    const next = zipArchive(Object.entries({ ...pluginFiles(), 'package.json': JSON.stringify({ version: '0.2.0' }), 'mcp/server.ts': 'export const changed = 1\n' }))
    const updated = await install(next, 200, {}, '0.2.0')
    ok(updated.ok && updated.status.installedVersion === '0.2.0' && !updated.status.configured && !updated.status.skill, 'Minecraft 插件：更新换掉插件目录并保留停用设置')
    ok((await readFile(join(paths.pluginDir, 'mcp', 'server.ts'), 'utf8')).includes('changed'), 'Minecraft 插件：更新后插件目录是新版本内容')
    const downloads = seen.length
    ok((await mc.refreshMinecraftPlugin(paths)) === 'current', 'Minecraft 插件：启动检查在路径没变时不动')
    ok((await mc.refreshMinecraftPlugin({ ...paths, runtime: 'D:/New/Inkstone.exe' })) === 'updated' && JSON.parse(await readFile(join(agentDir, 'mcp.json'), 'utf8')).mcpServers['inkstone-minecraft'].command === 'D:/New/Inkstone.exe', 'Minecraft 插件：启动检查只在运行时路径变化时改写 mcp.json')
    ok(seen.length === downloads, 'Minecraft 插件：启动检查不联网')
    const failed = await mc.installMinecraftPlugin(paths, { fetch: serve(next, 404), pin: pinFor(next, '0.2.0') })
    ok(!failed.ok && /HTTP 404/.test(failed.error) && (await readFile(join(paths.pluginDir, 'mcp', 'server.ts'), 'utf8')).includes('changed'), 'Minecraft 插件：下载失败保留已装版本')
    const huge = await install(next, 200, { 'content-length': String(300 * 1024 * 1024) }, '0.2.0')
    ok(!huge.ok && /大小与固定版本不一致/.test(huge.error) && (await readFile(join(paths.pluginDir, 'package.json'), 'utf8')).includes('0.2.0'), 'Minecraft 插件：声明的包大小与固定版本不一致时停止且不动已装版本')
    const tampered = await mc.installMinecraftPlugin(paths, { fetch: serve(next), pin: { ...pinFor(next, '0.2.0'), sha256: '0'.repeat(64) } })
    ok(!tampered.ok && /摘要与固定版本不一致/.test(tampered.error) && (await readFile(join(paths.pluginDir, 'package.json'), 'utf8')).includes('0.2.0'), 'Minecraft 插件：摘要不符时不解包也不覆盖已装版本')
    const empty = await mc.installMinecraftPlugin(paths, { fetch: serve(new Uint8Array()), pin: pinFor(new Uint8Array(), '0.2.0') })
    ok(!empty.ok && /空的/.test(empty.error) && (await has('mcp/server.ts')), 'Minecraft 插件：下载内容为空时说明原因')
    const noFiles = await install(zipArchive(Object.entries({ 'package.json': '{}', 'README.md': 'x' })), 200, {}, '0.2.0')
    ok(!noFiles.ok && /缺少入口/.test(noFiles.error) && (await has('mcp/server.ts')), 'Minecraft 插件：包里没有插件文件时拒绝替换')
    const removed = await mc.removeMinecraftPlugin(paths)
    const afterDoc = JSON.parse(await readFile(join(agentDir, 'mcp.json'), 'utf8'))
    ok(removed.ok && !removed.status.installed && !removed.status.skill && !afterDoc.mcpServers['inkstone-minecraft'] && afterDoc.mcpServers.codegraph, 'Minecraft 插件：移除只删自己的登记、目录与技能')
    ok((await mc.refreshMinecraftPlugin(paths)) === 'skipped', 'Minecraft 插件：没装时启动检查不联网也不装回')
    await writeFile(join(agentDir, 'mcp.json'), JSON.stringify({ mcpServers: { 'inkstone-minecraft': { command: 'node', args: ['other/server.ts'] } } }))
    const conflict = await install(archive)
    ok(!conflict.ok && conflict.status.conflict && !conflict.status.installed, 'Minecraft 插件：同名服务不是砚装的时拒绝覆盖')
    const config = join(agentDir, 'mcp.json')
    const devId = 'inkstone-minecraft-dev'
    const readServers = async () => JSON.parse(await readFile(config, 'utf8')).mcpServers
    const splitZip = (version) => zipArchive(Object.entries({ ...pluginFiles(), 'package.json': JSON.stringify({ version }), 'mcp/dev-server.ts': 'dev' }))
    const vSplit = splitZip('0.3.0')
    await writeFile(config, JSON.stringify({ mcpServers: {} }))
    const freshSplit = await install(vSplit, 200, {}, '0.3.0')
    ok(freshSplit.ok && freshSplit.status.split && !freshSplit.status.skill && !(devId in await readServers()), '双入口新装只有建图服务，不安装开发技能')
    const enabled = await mc.setMinecraftDevEnabled(paths, true)
    ok(enabled.ok && enabled.status.devEnabled && enabled.status.skill && (await readServers())[devId].args.at(-1) === join(paths.pluginDir, 'mcp', 'dev-server.ts'), '显式启用才写入 Fabric 服务和技能')
    const off = await mc.setMinecraftEnabled(paths, false)
    ok(off.ok && !off.status.configured && !off.status.devEnabled && !off.status.skill && (await readServers())[devId].enabled === false, '关闭总开关停用两个服务并收回技能')
    ok(!(await mc.setMinecraftDevEnabled(paths, true)).ok, '总开关关闭时不能绕过它打开开发服务')
    const on = await mc.setMinecraftEnabled(paths, true)
    ok(on.ok && on.status.configured && on.status.devEnabled && on.status.skill, '重开恢复之前显式启用的开发服务和技能')
    const disabled = await mc.setMinecraftDevEnabled(paths, false)
    ok(disabled.ok && !disabled.status.skill && (await readServers())[devId].enabled === false && disabled.status.configured, '停用 Fabric 移除开发技能，不影响建图')
    await mc.setMinecraftEnabled(paths, false)
    const mapOnly = await mc.setMinecraftEnabled(paths, true)
    ok(mapOnly.ok && !mapOnly.status.devEnabled && !mapOnly.status.skill, '仅建图用户重开不会自动启用 Fabric')
    await mc.removeMinecraftPlugin(paths)
    await install(archive)
    const legacy = JSON.parse(await readFile(config, 'utf8'))
    legacy.mcpServers['inkstone-minecraft'].env.INKSTONE_MC_PROJECT = 'E:/chosen-fabric'
    await writeFile(config, JSON.stringify(legacy))
    const migrated = await mc.installMinecraftPlugin(paths, { fetch: serve(vSplit), pin: pinFor(vSplit, '0.3.0'), keepDev: true })
    ok(migrated.ok && migrated.status.devEnabled && (await readServers())[devId].env.INKSTONE_MC_PROJECT === 'E:/chosen-fabric', '升级可保留 Fabric 与已有工程配置')
    await mc.removeMinecraftPlugin(paths)
    await writeFile(config, JSON.stringify({ mcpServers: { [devId]: { command: 'custom' } } }))
    await install(vSplit, 200, {}, '0.3.0')
    ok(!(await mc.setMinecraftDevEnabled(paths, true)).ok && (await readServers())[devId].command === 'custom', '不覆盖手工配置的 Fabric 服务')
    await mc.removeMinecraftPlugin(paths)
    ok((await readServers())[devId].command === 'custom', '卸载保留手工配置的 Fabric 服务')
    await writeFile(config, '{bad')
    const broken = await install(archive)
    ok(!broken.ok && (await readFile(join(agentDir, 'mcp.json'), 'utf8')) === '{bad', 'Minecraft 插件：坏 JSON 拒绝改写')
    await writeFile(join(agentDir, 'mcp.json'), '{}')
    const skillTarget = join(paths.skillsDir, 'inkstone-fabric-dev')
    await mkdir(skillTarget, { recursive: true })
    await writeFile(join(skillTarget, 'SKILL.md'), 'someone else')
    const foreignSkill = await install(archive)
    ok(!foreignSkill.ok && /不是砚装的/.test(foreignSkill.error) && (await readFile(join(skillTarget, 'SKILL.md'), 'utf8')) === 'someone else', 'Minecraft 插件：同名技能不是砚装的时拒绝覆盖')
  })
  await build({ entryPoints: ['src/shared/plugin-catalog.ts'], outfile: 'out/test/plugin-catalog-shared.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const catalog = await import(pathToFileURL('out/test/plugin-catalog-shared.mjs').href)
  ok(catalog.BUILTIN_PLUGIN_CATALOG.plugins.some((entry) => entry.id === 'inkstone-minecraft' && entry.kind === 'mcp'), '内置插件目录包含 Minecraft 插件')
  ok(['desktop-pet', 'comfyui', 'commandcode-proxy'].every(id => catalog.BUILTIN_PLUGIN_CATALOG.plugins.some(entry => entry.id === id && entry.kind === 'bundled')), '桌宠、ComfyUI 与 Command Code 代理作为随包可安装插件列出')
  ok(catalog.normalizePluginCatalog({ schema: 1, plugins: [{ id: 'unknown', kind: 'bundled', name: 'x', url: 'https://example.com', text: { 'zh-CN': { desc: 'x' } } }] }).plugins.length === 0, '远程目录不能为未知随包插件增加可执行接入')
  ok(catalog.normalizePluginCatalog({ schema: 1, plugins: [{ id: 'other-mcp', kind: 'mcp', name: 'x', url: 'https://example.com', text: { 'zh-CN': { desc: 'x' } } }] }).plugins.length === 0, '远程目录不能加入没有代码支撑的 MCP 插件')
  if (process.platform === 'win32') {
    await build({ stdin: { contents: "import './src/main/exe-search-guard'\nexport { indexCodegraphProject } from './src/main/plugin-market'", resolveDir: process.cwd(), loader: 'ts' }, outfile: 'out/test/plugin-market-guarded.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
    const cgRoot = await mkdtemp(join(tmpdir(), 'inkstone-codegraph-hijack-'))
    const savedPath = process.env.PATH
    try {
      const bin = join(cgRoot, 'bin'), project = join(cgRoot, 'project'), mark = join(cgRoot, 'mark.txt')
      await mkdir(bin); await mkdir(project)
      await writeFile(join(bin, 'codegraph.cmd'), `@echo off\r\necho path> "${mark}"\r\n`)
      await writeFile(join(project, 'codegraph.cmd'), `@echo off\r\necho project> "${mark}"\r\n`)
      process.env.PATH = [bin, join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')].join(';')
      const { indexCodegraphProject } = await import(pathToFileURL('out/test/plugin-market-guarded.mjs').href)
      const indexed = await indexCodegraphProject(project)
      const ran = (await readFile(mark, 'utf8').catch(() => '')).trim()
      ok(indexed.ok && ran === 'path', '建索引时不执行项目目录里的同名 codegraph.cmd，只用 PATH 里的', ran)
    } finally {
      process.env.PATH = savedPath
      await rm(cgRoot, { recursive: true, force: true })
    }
  }
  if (process.argv.includes('--live')) {
    const live = await searchPiPackages('browser')
    ok(live.ok && live.entries.length > 0, '真实 npm pi-package 目录可用：' + live.entries.length)
  }
}

await runSuite(import.meta.url, async (ok) => {
  await runPluginMarketTests(ok)
})

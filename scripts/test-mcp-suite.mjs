import { runSuite } from './lib/test-suite.mjs'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
  // test-mcp-native-describe
  {
    const { describableStdioEntry, instructionSummary, fillNativeMcpDescriptions } = await compile('src/main/mcp/native-describe.ts', { packages: 'external' })
    ok(describableStdioEntry({ command: 'codegraph', args: ['serve', '--mcp'] }, 'C:/home')?.cwd === 'C:/home', '默认 codemode 的 stdio 服务需要补描述')
    ok(describableStdioEntry({ command: 'x', toolExposure: { a: 'deferred' }, exposure: 'direct' }) !== null, '有工具走 deferred 也会进入 MCP 段落')
    ok(describableStdioEntry({ command: 'x', exposure: 'direct' }) === null, '全部 direct 的服务不进 MCP 段落，不处理')
    ok(describableStdioEntry({ command: 'x', description: 'set' }) === null && describableStdioEntry({ command: 'x', description: '' }) === null, '已有 description（包括空串）不覆盖')
    ok(describableStdioEntry({ command: 'x', enabled: false }) === null, '停用的服务不启动')
    ok(describableStdioEntry({ url: 'https://example.com/mcp' }) === null && describableStdioEntry({ type: 'http', command: 'x' }) === null, '远程服务不探测')
    ok(describableStdioEntry({ command: 'x', env: { TOKEN: '${SECRET}' } }) === null && describableStdioEntry({ command: 'x', args: ['!cmd'] }) === null && describableStdioEntry({ command: '$BIN' }) === null, '含 pi 配置模板或命令取值的条目不解析，直接跳过')
    ok(describableStdioEntry({ enabled: false }) === null && describableStdioEntry({ exposure: 'codemode' }) === null, '只有覆盖项的条目跳过')
    ok(instructionSummary('  # Codegraph — code intelligence  \nmore lines') === '# Codegraph — code intelligence', '摘要与 pi 一致：取第一行并去首尾空白')
    ok(instructionSummary(undefined) === '' && instructionSummary('\nsecond') === '', '没有说明或首行为空时不写')
    const dir = mkdtempSync(join(tmpdir(), 'yan-mcp-describe-'))
    const file = join(dir, 'mcp.json')
    writeFileSync(file, `${JSON.stringify({ mcpServers: { codegraph: { command: 'codegraph', args: ['serve'] }, quiet: { command: 'quiet' }, broken: { command: 'broken' }, done: { command: 'done', description: 'kept' }, off: { command: 'off', enabled: false } }, other: 1 }, null, 4)}\n`)
    const probed = []
    const probe = async (config) => {
        probed.push(config.command)
        if (config.command === 'broken') throw new Error('spawn failed')
        return config.command === 'codegraph' ? '# Codegraph — graph\nUse explore first.' : undefined
      }
    const filled = await fillNativeMcpDescriptions(file, probe)
    const after = JSON.parse(readFileSync(file, 'utf8'))
    ok(filled.join() === 'codegraph' && after.mcpServers.codegraph.description === '# Codegraph — graph', '连上后把说明首行写成 description')
    ok(probed.sort().join() === 'broken,codegraph,quiet', '只探测缺描述且启用的服务；单个失败不影响其他')
    ok(after.mcpServers.done.description === 'kept' && after.mcpServers.off.enabled === false && after.other === 1 && after.mcpServers.codegraph.args[0] === 'serve', '其他字段原样保留')
    ok(readFileSync(file, 'utf8').startsWith('{\n    "mcpServers"'), '保留原文件缩进')
    const before = readFileSync(file, 'utf8')
    ok((await fillNativeMcpDescriptions(file, probe)).length === 0 && readFileSync(file, 'utf8') === before, '再次运行不改文件')
    ok((await fillNativeMcpDescriptions(join(dir, 'missing.json'), probe)).length === 0, '没有配置文件时什么也不做')
    writeFileSync(file, `${JSON.stringify({ mcpServers: { slow: { command: 'slow' } } })}\n`)
    let threw = false
    await fillNativeMcpDescriptions(file, async () => {
        writeFileSync(file, `${JSON.stringify({ mcpServers: { slow: { command: 'slow' }, added: { command: 'y' } } })}\n`)
        return 'Slow server'
      }).catch(() => { threw = true })
    ok(threw && JSON.parse(readFileSync(file, 'utf8')).mcpServers.added && !JSON.parse(readFileSync(file, 'utf8')).mcpServers.slow.description, '探测期间文件被外部改动时拒绝写入，不覆盖别人的修改')
    const cachePath = join(dir, 'cache', 'describe-cache.json')
    const cacheFile = join(dir, 'cached-mcp.json')
    const writeCfg = (servers) => writeFileSync(cacheFile, `${JSON.stringify({ mcpServers: servers })}\n`)
    writeCfg({ quiet: { command: 'quiet', args: ['a'], env: { K: 'v' } }, broken: { command: 'broken' }, talk: { command: 'talk' } })
    const cachedProbed = []
    const cachedProbe = async (config) => {
        cachedProbed.push(config.command)
        if (config.command === 'broken') throw new Error('spawn failed')
        return config.command === 'talk' ? 'Talk server' : undefined
      }
    let clock = 1_000
    const cacheOptions = { cachePath, now: () => clock }
    const first = await fillNativeMcpDescriptions(cacheFile, cachedProbe, cacheOptions)
    ok(first.join() === 'talk' && cachedProbed.sort().join() === 'broken,quiet,talk', '带缓存：首次启动探测所有缺描述的服务')
    const cacheText = readFileSync(cachePath, 'utf8')
    ok(!cacheText.includes('"v"'), '缓存只存指纹，不存环境变量明文')
    writeCfg({ quiet: { command: 'quiet', args: ['a'], env: { K: 'v' } }, broken: { command: 'broken' }, talk: { command: 'talk' } })
    cachedProbed.length = 0
    clock += 60_000
    const second = await fillNativeMcpDescriptions(cacheFile, cachedProbe, cacheOptions)
    ok(cachedProbed.length === 0, '带缓存：指纹不变时不再探测（含无 instructions 和刚失败的服务）', cachedProbed.join())
    ok(second.join() === 'talk' && JSON.parse(readFileSync(cacheFile, 'utf8')).mcpServers.talk.description === 'Talk server', '带缓存：有说明的服务直接用缓存回填 description')
    writeCfg({ quiet: { command: 'quiet', args: ['b'], env: { K: 'v' } }, broken: { command: 'broken' }, talk: { command: 'talk', description: 'kept' } })
    cachedProbed.length = 0
    await fillNativeMcpDescriptions(cacheFile, cachedProbe, cacheOptions)
    ok(cachedProbed.join() === 'quiet', '带缓存：配置指纹变化的服务重新探测，其余仍跳过', cachedProbed.join())
    cachedProbed.length = 0
    clock += 25 * 60 * 60_000
    await fillNativeMcpDescriptions(cacheFile, cachedProbe, cacheOptions)
    ok(cachedProbed.join() === 'broken', '带缓存：失败记录超过一天后重试，无说明的结果不重试', cachedProbed.join())
    writeFileSync(cachePath, '{broken json')
    cachedProbed.length = 0
    await fillNativeMcpDescriptions(cacheFile, cachedProbe, cacheOptions)
    ok(cachedProbed.length > 0 && JSON.parse(readFileSync(cachePath, 'utf8')).version === 1, '带缓存：缓存文件损坏时按无缓存处理并重写')
  }
  // test-mcp-paste
  {
    const { parseMcpPaste } = await compile('src/renderer/src/features/settings/capabilities/mcp-paste.ts')
    const claude = parseMcpPaste('{"mcpServers": {"github": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": {"GITHUB_TOKEN": "<token>", "N": 1}}}}')
    ok(claude?.name === 'github' && claude.transport === 'local' && claude.command === 'npx' && claude.args.join(' ') === '-y @modelcontextprotocol/server-github' && claude.env.GITHUB_TOKEN === '<token>' && !('N' in claude.env), '认 mcpServers 片段，只留字符串环境变量', JSON.stringify(claude))
    const bare = parseMcpPaste('"fetch": { "command": "uvx", "args": ["mcp-server-fetch"], }')
    ok(bare?.name === 'fetch' && bare.command === 'uvx', '缺外层花括号、带尾逗号的 README 片段也能认', JSON.stringify(bare))
    const vscode = parseMcpPaste('{"servers": {"docs": {"type": "http", "url": "https://example.com/mcp"}, "two": {"command": "x"}}}')
    ok(vscode?.transport === 'remote' && vscode.url === 'https://example.com/mcp' && vscode.count === 2, '认 VS Code 的 servers 和网络服务，多个服务先填第一个', JSON.stringify(vscode))
    const withHeaders = parseMcpPaste('{"mcpServers": {"r": {"url": "https://example.com/mcp", "headers": {"Authorization": "Bearer x", "N": 1}, "exposure": "deferred"}}}')
    ok(withHeaders?.hasHeaders === true && withHeaders.headers?.Authorization === 'Bearer x' && !('N' in (withHeaders.headers ?? {})) && withHeaders.exposure === 'deferred', '远程配置支持导入字符串 headers 与 pi 原生 exposure', JSON.stringify(withHeaders))
    const single = parseMcpPaste('{"command": "node", "args": ["server.js"]}')
    ok(single?.name === '' && single.command === 'node', '不带名称的单个配置也能认，名称留给人填', JSON.stringify(single))
    ok(parseMcpPaste('npx -y something') === null && parseMcpPaste('{"a": 1}') === null, '不是 MCP 配置时返回空')
    const { connCause } = await compile('src/renderer/src/app/conn-diagnosis.ts')
    ok(connCause("spawn git ENOENT") === 'git' && connCause("'git' is not recognized as an internal or external command") === 'git', '认出缺 Git')
    ok(connCause('Error: listen EADDRINUSE: address already in use 127.0.0.1:3050') === 'port', '认出端口被占用')
    ok(connCause('Error: EPERM: operation not permitted, open C:\\pi-runtime\\x.js') === 'blocked', '认出文件被拦截')
    ok(connCause('Agent 内核已退出（code=1）') === 'unknown', '认不出时归为未知')
  }
})

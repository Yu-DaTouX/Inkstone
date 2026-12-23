import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { parseMcpPaste } = await compile('src/renderer/src/features/settings/capabilities/mcp-paste.ts')
  const claude = parseMcpPaste('{"mcpServers": {"github": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": {"GITHUB_TOKEN": "<token>", "N": 1}}}}')
  ok(claude?.name === 'github' && claude.transport === 'local' && claude.command === 'npx' && claude.args.join(' ') === '-y @modelcontextprotocol/server-github' && claude.env.GITHUB_TOKEN === '<token>' && !('N' in claude.env), '认 mcpServers 片段，只留字符串环境变量', JSON.stringify(claude))
  const bare = parseMcpPaste('"fetch": { "command": "uvx", "args": ["mcp-server-fetch"], }')
  ok(bare?.name === 'fetch' && bare.command === 'uvx', '缺外层花括号、带尾逗号的 README 片段也能认', JSON.stringify(bare))
  const vscode = parseMcpPaste('{"servers": {"docs": {"type": "http", "url": "https://example.com/mcp"}, "two": {"command": "x"}}}')
  ok(vscode?.transport === 'remote' && vscode.url === 'https://example.com/mcp' && vscode.count === 2, '认 VS Code 的 servers 和网络服务，多个服务先填第一个', JSON.stringify(vscode))
  const withHeaders = parseMcpPaste('{"mcpServers": {"r": {"url": "https://example.com/mcp", "headers": {"Authorization": "Bearer x"}}}}')
  ok(withHeaders?.hasHeaders === true && !JSON.stringify(withHeaders).includes('Bearer'), '远程配置带 headers 时标记未导入，且不保留令牌值', JSON.stringify(withHeaders))
  const single = parseMcpPaste('{"command": "node", "args": ["server.js"]}')
  ok(single?.name === '' && single.command === 'node', '不带名称的单个配置也能认，名称留给人填', JSON.stringify(single))
  ok(parseMcpPaste('npx -y something') === null && parseMcpPaste('{"a": 1}') === null, '不是 MCP 配置时返回空')

  const { connCause } = await compile('src/renderer/src/app/conn-diagnosis.ts')
  ok(connCause("spawn git ENOENT") === 'git' && connCause("'git' is not recognized as an internal or external command") === 'git', '认出缺 Git')
  ok(connCause('Error: listen EADDRINUSE: address already in use 127.0.0.1:3050') === 'port', '认出端口被占用')
  ok(connCause('Error: EPERM: operation not permitted, open C:\\pi-runtime\\x.js') === 'blocked', '认出文件被拦截')
  ok(connCause('Agent 内核已退出（code=1）') === 'unknown', '认不出时归为未知')
})

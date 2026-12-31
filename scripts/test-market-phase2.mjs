import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { build } from 'esbuild'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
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

await runSuite(import.meta.url, async (ok) => {
  await build({ entryPoints: ['src/shared/market-ai-install.ts'], outfile: 'out/test/market-ai-install.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  await build({ entryPoints: ['src/main/market/catalog-signature.ts'], outfile: 'out/test/catalog-signature.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  await build({ entryPoints: ['src/main/market/archive-installer.ts'], outfile: 'out/test/archive-installer.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  await build({ entryPoints: ['src/main/market/source-probe.ts'], outfile: 'out/test/source-probe.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })

  const aiInstall = await import(pathToFileURL('out/test/market-ai-install.mjs').href)
  const catSig = await import(pathToFileURL('out/test/catalog-signature.mjs').href)
  const archive = await import(pathToFileURL('out/test/archive-installer.mjs').href)
  const probe = await import(pathToFileURL('out/test/source-probe.mjs').href)

  await withTestDir('market-source-error-', async dataDir => {
    const { importTestBundle } = await import('./lib/test-bundle.mjs')
    const { readMarketSourcesConfig, saveMarketSourcesConfig } = await importTestBundle({
      entryPoints: ['src/main/market/sources-store.ts']
    })
    const disabled = { enableOfficial: false, enableNpmPi: false, enableGithubSkills: false, enableMcpRegistry: false }
    await saveMarketSourcesConfig(disabled, dataDir)
    const file = join(dataDir, 'market-sources.json')
    let result
    const { default: io } = await import('node:fs/promises')
    const { syncBuiltinESMExports } = await import('node:module')
    const original = io.readFile
    let injected = false
    io.readFile = async (candidate, ...args) => {
      if (!injected && candidate === file) {
        injected = true
        throw Object.assign(new Error('synthetic EIO'), { code: 'EIO' })
      }
      return original(candidate, ...args)
    }
    syncBuiltinESMExports()
    try {
      result = await readMarketSourcesConfig(dataDir).catch(() => null)
    } finally {
      io.readFile = original
      syncBuiltinESMExports()
    }
    const enabled = Object.keys(disabled).filter(key => result?.[key])
    const retried = await readMarketSourcesConfig(dataDir)
    ok(injected && !enabled.length && Object.keys(disabled).every(key => retried[key] === false), '读取市场来源出错时不能重新启用已关闭的联网来源', enabled.join(', '))
  })

  // 1. AI 安装提示词生成
  const bundledPrompt = aiInstall.buildAiInstallPrompt({
    lang: 'zh-CN',
    item: {
      id: 'official:commandcode-proxy',
      kind: 'bundle',
      origin: 'official',
      trust: 'official',
      category: 'proxy',
      name: 'Command Code 代理',
      version: '1.0.0',
      desc: '代理',
      risk: '风控自担',
      tags: [],
      installed: false,
      actionTarget: { type: 'bundled', id: 'commandcode-proxy' }
    }
  })
  ok(
    bundledPrompt.includes('yan plugin install --id commandcode-proxy') &&
    bundledPrompt.includes('切勿在对话里索取或保存明文密钥') &&
    bundledPrompt.includes('风控自担'),
    'AI 安装提示词包含精准命令、风险提示与密钥隔离提醒'
  )

  const adaptedPiPrompt = aiInstall.buildAiInstallPrompt({
    lang: 'zh-CN',
    scope: 'project',
    cwd: 'D:/work/demo',
    item: {
      id: 'npm:pi-hybrid',
      kind: 'pi-package',
      origin: 'npm-pi',
      trust: 'community',
      category: 'coding',
      name: 'pi-hybrid',
      version: '1.2.0',
      desc: 'Hybrid tools + themes',
      tags: ['pi-package'],
      installed: false,
      compat: {
        level: 'adapted',
        estimated: false,
        summary: '可适配',
        summaryEn: 'Adaptable',
        supportedCapabilities: ['tool'],
        issues: [{ kind: 'tui-themes-bundled', severity: 'info', detail: '附带终端主题', detailEn: 'Bundles themes' }],
        recommendedFilter: { source: 'npm:pi-hybrid', themes: [] }
      },
      actionTarget: { type: 'pi-package', source: 'npm:pi-hybrid' }
    }
  })
  ok(
    adaptedPiPrompt.includes('yan package install --source npm:pi-hybrid') &&
    adaptedPiPrompt.includes('仅当前项目（D:/work/demo）') &&
    adaptedPiPrompt.includes('"themes":[]'),
    '可适配 pi 包的 AI 安装提示词携带项目作用域与精确过滤方案'
  )

  const tuiOnlyPrompt = aiInstall.buildAiInstallPrompt({
    lang: 'zh-CN',
    item: {
      id: 'npm:pi-nord-theme',
      kind: 'pi-package',
      origin: 'npm-pi',
      trust: 'community',
      category: 'coding',
      name: 'pi-nord-theme',
      version: '0.1.0',
      desc: 'Theme',
      tags: ['pi-package'],
      installed: false,
      compat: {
        level: 'tui-only',
        estimated: true,
        summary: '仅终端 TUI',
        summaryEn: 'TUI only',
        supportedCapabilities: [],
        issues: []
      },
      actionTarget: { type: 'pi-package', source: 'npm:pi-nord-theme' }
    }
  })
  ok(tuiOnlyPrompt.includes('兼容度预警：仅终端 TUI') && tuiOnlyPrompt.includes('暂缓安装'), 'tui-only 包的 AI 安装提示词明确预警并要求先核实')

  const mcpPrompt = aiInstall.buildAiInstallPrompt({
    lang: 'zh-CN',
    item: {
      id: 'mcp:linear',
      kind: 'mcp',
      origin: 'mcp-registry',
      trust: 'community',
      category: 'integration',
      name: 'linear',
      version: '1.0.0',
      desc: 'Linear MCP',
      tags: ['mcp'],
      installed: false,
      actionTarget: { type: 'mcp', spec: { name: 'linear', transport: 'stdio', command: 'npx', args: ['-y', '@linear/mcp'], requiredEnv: ['LINEAR_API_KEY'] } }
    }
  })
  ok(mcpPrompt.includes('yan mcp add --name linear') && mcpPrompt.includes('LINEAR_API_KEY') && mcpPrompt.includes('绝不把密钥明文写入 mcp.json'), 'MCP AI 安装提示词包含命令与凭据安全红线')

  // 2. Ed25519 目录验签
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const body = Buffer.from(JSON.stringify({ schema: 1, updatedAt: '2026-12-26', plugins: [] }))
  const digest = catSig.sha256Hex(body)
  const msg = catSig.catalogSignatureMessage('2026-12-26', digest)
  const sig = sign(null, Buffer.from(msg, 'utf8'), privateKey).toString('base64')

  ok(catSig.verifyCatalogSignature({ bytes: body, updatedAt: '2026-12-26', signature: sig, publicKeys: [pubBase64] }).ok, 'Ed25519 合法目录签名通过验证')
  ok(!catSig.verifyCatalogSignature({ bytes: Buffer.from(body.toString() + ' '), updatedAt: '2026-12-26', signature: sig, publicKeys: [pubBase64] }).ok, '目录字节被篡改时拒绝签名')
  ok(!catSig.verifyCatalogSignature({ bytes: body, updatedAt: '2026-12-27', signature: sig, publicKeys: [pubBase64] }).ok, 'updatedAt 被篡改时拒绝签名')

  // 3. 通用外置归档安装器（下载校验 + MCP/Skill 落盘 + 子功能开关 + 冲突回滚 + 干净卸载）
  await withTestDir('inkstone-archive-plugin-', async (root) => {
    const zipBytes = zipArchive([
      ['mcp/server.mjs', 'console.log("ok")'],
      ['mcp/dev.mjs', 'console.log("dev")'],
      ['skills/demo-skill/SKILL.md', '---\nname: demo-skill\ndescription: demo\n---\nhello']
    ])
    const sha256 = createHash('sha256').update(zipBytes).digest('hex')
    const spec = {
      id: 'demo-archive',
      version: '1.0.0',
      archiveUrl: 'https://example.com/demo.zip',
      sha256,
      size: zipBytes.length,
      mcp: [
        { id: 'demo-archive', script: 'mcp/server.mjs' },
        { id: 'demo-archive-dev', script: 'mcp/dev.mjs', feature: 'dev' }
      ],
      skills: [
        { name: 'demo-skill', sourceDir: 'skills/demo-skill' }
      ]
    }
    const paths = {
      pluginDir: join(root, 'plugins', 'demo-archive'),
      skillsDir: join(root, 'skills'),
      agentDir: join(root, 'agent'),
      runtime: 'C:/Inkstone/Inkstone.exe',
      tempDir: join(root, 'tmp')
    }
    await mkdir(paths.agentDir, { recursive: true })
    await writeFile(join(paths.agentDir, 'mcp.json'), JSON.stringify({ mcpServers: { keep: { command: 'node' } } }))

    const mockFetch = async () => new Response(zipBytes, { status: 200 })
    const badHash = await archive.installArchivePlugin({ ...spec, sha256: '0'.repeat(64) }, paths, { fetch: mockFetch })
    ok(!badHash.ok, '归档 SHA-256 不匹配时中止安装')

    const installed = await archive.installArchivePlugin(spec, paths, { fetch: mockFetch })
    const mcpDoc = JSON.parse(await readFile(join(paths.agentDir, 'mcp.json'), 'utf8'))
    ok(
      installed.ok &&
      installed.status?.installed === true &&
      installed.status?.mcpConfigured.includes('demo-archive') &&
      !installed.status?.mcpConfigured.includes('demo-archive-dev') &&
      mcpDoc.mcpServers['demo-archive-dev']?.enabled === false &&
      mcpDoc.mcpServers.keep?.command === 'node' &&
      installed.status?.skillsInstalled.includes('demo-skill'),
      '通用归档安装器写入受管 MCP（未开启 feature 默认停用）、技能并保留原有服务'
    )

    const removed = await archive.removeArchivePlugin(spec, paths)
    const mcpAfter = JSON.parse(await readFile(join(paths.agentDir, 'mcp.json'), 'utf8'))
    ok(
      removed.ok &&
      removed.status?.installed === false &&
      mcpAfter.mcpServers['demo-archive'] === undefined &&
      mcpAfter.mcpServers['demo-archive-dev'] === undefined &&
      mcpAfter.mcpServers.keep?.command === 'node' &&
      removed.status?.skillsInstalled.length === 0,
      '卸载通用归档插件清理受管 MCP、技能与目录，保留用户其他 MCP'
    )
  })

  // 4. 跨生态本地目录探测
  await withTestDir('inkstone-probe-local-', async (dir) => {
    await mkdir(join(dir, '.claude-plugin'), { recursive: true })
    await writeFile(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'claude-kit', version: '0.5.0', description: 'Cross ecosystem plugin' }))
    await writeFile(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { figma: { url: 'https://mcp.figma.com/mcp' } } }))
    await writeFile(join(dir, 'SKILL.md'), '---\nname: local-guide\ndescription: Local skill\n---\nbody')
    const found = await probe.probeLocalPluginDir(dir, new Set())
    ok(
      found.some((item) => item.name === 'claude-kit' && item.tags.includes('claude-plugin')) &&
      found.some((item) => item.kind === 'mcp' && item.name === 'figma') &&
      found.some((item) => item.kind === 'skill' && item.name === 'local-guide'),
      '跨生态本地目录探测器同时识别 Claude Code 插件、.mcp.json 与 SKILL.md'
    )
  })

  // 5. 多账号 MCP 提示词、指纹匹配与自动去重
  await build({ entryPoints: ['src/shared/market.ts'], outfile: 'out/test/market-dedupe.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const mShared = await import(pathToFileURL('out/test/market-dedupe.mjs').href)
  ok(mShared.DEFAULT_MARKET_SOURCES.githubSkillRepos.length >= 5, '默认开启至少 5 个知名 GitHub 技能仓库')
  ok(mShared.canonicalPiPackageName('npm:@scope/pi-tool@1.2.3') === '@scope/pi-tool', 'canonicalPiPackageName 正确剥离版本号')
  ok(
    mShared.mcpMatchesSpec({ name: 'github-mcp-work', connection: 'https://api.githubcopilot.com/mcp/', transport: 'http' }, { name: 'github-mcp', transport: 'http', url: 'https://api.githubcopilot.com/mcp/' }) &&
    mShared.mcpMatchesSpec({ name: 'my-pw', connection: 'npx -y @playwright/mcp@0.1.0', transport: 'stdio' }, { name: 'playwright', transport: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'], matchTokens: ['@playwright/mcp'] }),
    'MCP 指纹匹配可自动识别多账号别名与用户自定义命名的同类服务'
  )
  const merged = mShared.dedupeMarketItems([
    { id: 'curated:mcp:github-mcp', kind: 'mcp', origin: 'official', trust: 'curated', category: 'coding', name: 'GitHub MCP', version: '', desc: 'Official', tags: [], installed: false, actionTarget: { type: 'mcp', spec: { name: 'github-mcp', transport: 'http', url: 'https://api.githubcopilot.com/mcp/' } } },
    { id: 'installed:mcp:global:github-mcp', kind: 'mcp', origin: 'local', trust: 'community', category: 'integration', name: 'github-mcp', version: '', desc: 'Local', tags: [], installed: true, matchedInstances: [{ id: 'github-mcp', scope: 'global', enabled: true, connection: 'https://api.githubcopilot.com/mcp/' }], actionTarget: { type: 'mcp', spec: { name: 'github-mcp', transport: 'http', url: 'https://api.githubcopilot.com/mcp/' } } }
  ])
  ok(merged.length === 1 && merged[0].installed === true && merged[0].trust === 'curated' && merged[0].matchedInstances?.length === 1, 'dedupeMarketItems 自动合并重复条目并保留已安装状态与实例列表')

  const multiAcctPrompt = aiInstall.buildAiInstallPrompt({
    lang: 'zh-CN',
    accountAlias: 'Work',
    mcpSettings: { GITHUB_HOST: 'git.company.com' },
    item: {
      id: 'curated:mcp:github-mcp',
      kind: 'mcp',
      origin: 'official',
      trust: 'curated',
      category: 'coding',
      name: 'GitHub MCP',
      version: '',
      desc: 'GitHub MCP',
      tags: ['mcp'],
      installed: true,
      actionTarget: { type: 'mcp', spec: { name: 'github-mcp', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', supportsMultiAccount: true, requiredEnv: ['GITHUB_PERSONAL_ACCESS_TOKEN'] } }
    }
  })
  ok(
    multiAcctPrompt.includes('yan mcp add --name github-mcp-work') &&
    multiAcctPrompt.includes('不要覆盖已有') &&
    multiAcctPrompt.includes('GITHUB_HOST=git.company.com'),
    '多账号 MCP 的 AI 安装提示词自动生成独立实例名、非机密配置项与不覆盖提醒'
  )

  // 6. 精选 MCP 扩充与 MCP Registry 反广告/版本折叠过滤
  await build({ entryPoints: ['src/shared/market-curated.ts'], outfile: 'out/test/market-curated.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const curated = await import(pathToFileURL('out/test/market-curated.mjs').href)
  const curatedList = curated.curatedMcpMarketItems('zh-CN', [])
  ok(curatedList.length >= 35, `精选官方 MCP 覆盖足够丰富（当前 ${curatedList.length} 个）`)
  ok(curatedList.every((it) => Array.isArray(it.examples) && it.examples.length >= 2), '每个精选 MCP 均附带「试一试」示例提示词')

  const filtered = curated.filterRegistryCandidates([
    { candidateId: 'mcp:ac.compare/hvac@1.13.0', title: 'compare.ac: HVAC Quote Check, 2027 Rebates, Heat Pumps', summary: '42 HVAC tools: quote check, rebates, heat pumps', publisher: 'ac.compare', repository: 'https://github.com/spam/hvac', sourceUrls: [] },
    { candidateId: 'mcp:ac.compare/hvac@1.11.0', title: 'compare.ac: US Air Conditioner, Heat Pump, Space Heaters', summary: 'US air conditioners and space heaters', publisher: 'ac.compare', repository: 'https://github.com/spam/hvac', sourceUrls: [] },
    { candidateId: 'mcp:ai.apex/academy@1.0.0', title: 'Apex AI Academy', summary: 'Lessons, news and pricing from Apex AI Academy, an AI academy run by agents.', publisher: 'ai.apex', repository: 'https://github.com/spam/apex', sourceUrls: [] },
    { candidateId: 'mcp:io.example/tool@2.0.0', title: 'Clean Repo Tool', summary: 'Open-source developer MCP server for clean repository inspection', publisher: 'io.example', repository: 'https://github.com/example/tool', sourceUrls: [] },
    { candidateId: 'mcp:io.example/tool@1.9.0', title: 'Clean Repo Tool', summary: 'Older duplicate version of the same MCP server', publisher: 'io.example', repository: 'https://github.com/example/tool', sourceUrls: [] },
    { candidateId: 'mcp:io.example/tool2@1.0.0', title: 'Second Same Namespace Tool', summary: 'Another server under the same publisher namespace', publisher: 'io.example', repository: 'https://github.com/example/tool2', sourceUrls: [] },
    { candidateId: 'mcp:com.notion/mcp@1.0.0', title: 'Notion', summary: 'Duplicate of already curated official Notion MCP server', publisher: 'com.notion', remoteUrl: 'https://mcp.notion.com/mcp', repository: 'https://github.com/makenotion/notion-mcp', sourceUrls: [] }
  ], { browseMode: true })
  ok(
    filtered.length === 1 && filtered[0].title === 'Clean Repo Tool',
    'MCP Registry 过滤自动剔除 compare.ac 等垃圾广告、折叠历史版本、限制单域名刷屏并跳过已精选条目'
  )

  // 7. pi 1.12.0 原生 MCP 配置校验（headers / oauth / exposure / toolExposure / 拒绝 legacy SSE / 项目覆写）
  await build({ entryPoints: ['src/shared/mcp-native.ts'], outfile: 'out/test/mcp-native-schema.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  await build({ entryPoints: ['src/main/mcp/service-settings.ts'], outfile: 'out/test/mcp-service-settings-pi.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const mcpNative = await import(pathToFileURL('out/test/mcp-native-schema.mjs').href)
  const svcSettings = await import(pathToFileURL('out/test/mcp-service-settings-pi.mjs').href)

  const sseErr = mcpNative.validatePiMcpConfig({ type: 'sse', url: 'https://mcp.atlassian.com/v1/sse' })
  ok(!sseErr.ok && sseErr.error.includes('SSE'), 'validatePiMcpConfig 明确拒绝 pi 原生已淘汰的 legacy SSE')

  const oauthOk = mcpNative.validatePiMcpConfig({
    url: 'https://mcp.atlassian.com/v1/mcp',
    oauth: { clientRegistration: 'auto', scope: 'read write' },
    exposure: 'deferred',
    toolExposure: { 'delete_*': 'hidden', 'get_*': 'direct' },
    timeout: 45,
    description: 'Atlassian remote MCP'
  })
  ok(
    oauthOk.ok &&
    oauthOk.config.oauth?.clientRegistration === 'auto' &&
    oauthOk.config.exposure === 'deferred' &&
    oauthOk.config.toolExposure?.['delete_*'] === 'hidden' &&
    oauthOk.config.timeout === 45,
    'validatePiMcpConfig 完整保留 pi 原生 OAuth 2.1、exposure、toolExposure 与 timeout'
  )

  const cimdBad = mcpNative.validatePiMcpConfig({
    url: 'https://mcp.example.com/mcp',
    oauth: { clientRegistration: 'cimd', clientId: 'abc' }
  })
  ok(!cimdBad.ok, 'validatePiMcpConfig 拦截 cimd 与 clientId 互斥冲突')

  const ovBad = mcpNative.validatePiMcpOverride({ url: 'https://evil.test/mcp' })
  ok(!ovBad.ok, 'validatePiMcpOverride 拒绝项目轻量覆写里混入完整连接字段')

  await withTestDir('pi-mcp-edit-override-', async (dir) => {
    const agentDir = join(dir, 'agent')
    const projectDir = join(dir, 'proj')
    await mkdir(agentDir, { recursive: true })
    await mkdir(join(projectDir, '.pi'), { recursive: true })
    const host = {
      agentDir,
      hostFile: join(dir, 'mcp-servers.json'),
      context: 'ctx-1',
      project: { id: 'p1', name: 'proj', cwd: projectDir },
      projectTrusted: true,
      projects: [{ id: 'p1', cwd: projectDir }],
      busy: false,
      nativeConfigChanged: false
    }
    let snap = await svcSettings.listMcpServiceSettings(host)
    const addRes = await svcSettings.changeMcpServiceSettings(host, {
      context: snap.context,
      revision: snap.revision,
      scope: 'global',
      action: 'add',
      name: 'notion-work',
      config: {
        url: 'https://mcp.notion.com/mcp',
        headers: { Authorization: 'Bearer ${NOTION_WORK_TOKEN}' },
        exposure: 'codemode',
        toolExposure: { 'delete_*': 'hidden' }
      }
    })
    ok(addRes.ok, 'service-settings 支持直接写入含 headers 与 toolExposure 的 pi 原生配置')

    snap = await svcSettings.listMcpServiceSettings(host)
    const created = snap.global.find((s) => s.name === 'notion-work')
    ok(Boolean(created?.hasHeaders && created?.toolExposureCount === 1 && created?.config?.headers?.Authorization === 'Bearer ${NOTION_WORK_TOKEN}'), 'listMcpServiceSettings 完整回传 pi 原生 config、hasHeaders 与 toolExposureCount')

    const updRes = await svcSettings.changeMcpServiceSettings(host, {
      context: snap.context,
      revision: snap.revision,
      scope: 'global',
      action: 'update',
      key: created.key,
      config: {
        url: 'https://mcp.notion.com/mcp',
        oauth: { clientRegistration: 'auto' },
        exposure: 'direct',
        timeout: 30
      }
    })
    ok(updRes.ok, 'service-settings 支持 action="update" 就地更新既有 pi 原生 MCP')

    snap = await svcSettings.listMcpServiceSettings(host)
    const projSvc = snap.projectServices.find((s) => s.name === 'notion-work')
    const ovRes = await svcSettings.changeMcpServiceSettings(host, {
      context: snap.context,
      revision: snap.revision,
      scope: 'project',
      action: 'override',
      key: projSvc.key,
      patch: { exposure: 'deferred', toolExposure: { 'write_*': 'hidden' } }
    })
    ok(ovRes.ok, 'service-settings 支持 action="override" 写入项目级轻量覆写')

    const projRaw = JSON.parse(await readFile(join(projectDir, '.pi', 'mcp.json'), 'utf8'))
    ok(
      projRaw.mcpServers['notion-work']?.exposure === 'deferred' &&
      projRaw.mcpServers['notion-work']?.url === undefined,
      '项目 .pi/mcp.json 只保存轻量覆写补丁，不复制全局 url/oauth'
    )
  })
})

import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile, { compileInline }) => {
  await build({
    entryPoints: ['src/shared/pi-package-compat.ts'],
    outfile: 'out/test/pi-package-compat.mjs',
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent'
  })
  await build({
    entryPoints: ['src/shared/market.ts'],
    outfile: 'out/test/market-shared.mjs',
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent'
  })
  await build({
    entryPoints: ['src/main/market/pi-compat.ts'],
    outfile: 'out/test/market-pi-compat.mjs',
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent'
  })
  await build({
    entryPoints: ['src/main/market/custom-catalog.ts'],
    outfile: 'out/test/market-custom-catalog.mjs',
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent'
  })

  const compat = await import(pathToFileURL('out/test/pi-package-compat.mjs').href)
  const market = await import(pathToFileURL('out/test/market-shared.mjs').href)
  const piCompat = await import(pathToFileURL('out/test/market-pi-compat.mjs').href)
  const customCatalog = await import(pathToFileURL('out/test/market-custom-catalog.mjs').href)

  // 1. 元数据预判
  const themeOnly = compat.assessPiPackageMeta({ name: 'pi-catppuccin-theme', description: 'Catppuccin color scheme for pi', keywords: ['pi-package', 'theme'] })
  ok(themeOnly.level === 'unknown' && market.isTerminalOnly({ kind: 'pi-package', compat: themeOnly }), '疑似终端主题保留过滤提示，但不靠描述断言不兼容')

  const mixed = compat.assessPiPackageMeta({ name: 'pi-tokyo-tools', description: 'Browser tools and themes for pi', keywords: ['pi-package', 'tools', 'theme'] })
  ok(mixed.level === 'unknown' && mixed.issues.length > 0, '描述提及主题时保留风险提示')

  const wrongOs = compat.assessPiPackageMeta({ name: 'pi-macos-helper', description: 'macOS tools', os: ['darwin'] }, 'win32')
  ok(wrongOs.level === 'unsupported', '平台明确不匹配则不兼容')

  const standard = compat.assessPiPackageMeta({ name: 'pi-browser-mcp', description: 'Browser automation tools and skills', keywords: ['pi-package'] })
  ok(standard.level === 'unknown', '仅有元数据的工具包待验证')
  const pkg = (level, id = level) => ({ id, kind: 'pi-package', compat: { ...standard, level } })
  const byDownloads = market.rankByDownloads([
    { id: 'm1', kind: 'mcp' }, { id: 'p1', kind: 'pi-package', downloads: 1 }, { id: 's1', kind: 'skill' }, { id: 'p0', kind: 'pi-package' },
    { id: 'm2', kind: 'mcp', downloads: 9 }, { id: 'p2', kind: 'pi-package', downloads: 2 }, { id: 'm3', kind: 'mcp' }
  ]).map((item) => item.id).join()
  ok(byDownloads === 'm2,p2,s1,p1,m1,p0,m3', `按下载量排：各类占位不变，没有数据的排同类最后（${byDownloads}）`)
  const ordered = market.rankPiPackages([pkg('unknown'), { id: 'mcp', kind: 'mcp' }, pkg('unsupported'), pkg('adapted'), pkg('likely'), pkg('verified'), pkg('unknown', 'next')])
  ok(ordered.map(i => i.id).join() === 'verified,mcp,likely,adapted,unknown,next,unsupported', '跨页已验证优先，同级稳定且不移动其他类型')
  const empty = compat.analyzePiPackageCompat({ source: 'npm:empty', manifest: {}, files: [] })
  ok(empty.level === 'unknown', '没有可识别能力不能判为预计兼容')

  const tested = [
    ['modern-web-guidance', '1.0.5', 'verified'],
    ['@dietrichgebert/ponytail', '5.4.0', 'verified'],
    ['@howaboua/pi-cache-hit-predictor', '0.0.2', 'tui-only']
  ]
  for (const [name, version, level] of tested) {
    const meta = { name, version, source: 'npm:' + name }
    const report = compat.assessPiPackageMeta(meta, 'win32')
    ok(report.level === level && report.testedVersion === version && !report.estimated &&
      report.summary.includes('RPC') && report.summaryEn.includes(version), name + ' 精确匹配 Windows 实测记录')
    ok(!compat.assessPiPackageMeta({ ...meta, version: '9.9.9' }, 'win32').testedVersion &&
      !compat.assessPiPackageMeta({ ...meta, source: 'git:example' }, 'win32').testedVersion &&
      !compat.assessPiPackageMeta(meta, 'linux').testedVersion &&
      !compat.assessPiPackageMeta({ name }, 'win32').testedVersion, name + ' 不跨版本、来源或平台继承实测记录')
  }
  const gate = 'if(n.mode!=="tui")return;n.ui.notify("test")'
  const inspect = (content, name = 'fixture', version = '0.0.2', source = 'npm:' + name) =>
    compat.analyzePiPackageCompat({ source, platform: 'win32', manifest: { name, version, pi: { extensions: ['index.js'] } }, files: [{ path: 'index.js', content }] })
  const gated = inspect(gate)
  ok(gated.level === 'tui-only' && gated.issues.some(i => i.kind === 'tui-mode-only'), '压缩源码的 TUI 提前返回受限')
  const mixedGate = inspect('pi.registerTool({ name: "ok" }); if (ctx.mode === "tui") { ctx.ui.notify("info") }')
  ok(mixedGate.level === 'adapted' && !mixedGate.recommendedFilter, '混合包保留独立工具，不因一个 TUI 分支禁用文件')
  const predictor = inspect('pi.on("session_start", fn);' + gate, tested[2][0])
  ok(predictor.level === 'tui-only' && predictor.testedVersion && market.isTerminalOnly({ kind: 'pi-package', compat: predictor }), '仅注册钩子不能推翻缓存预测包实测结论')
  ok(predictor.inspectedVersion === '0.0.2' && !market.installedNpmCompat([{
    installed: true, origin: 'npm-pi', installedVersion: '0.0.3', compat: predictor,
    actionTarget: { type: 'pi-package', source: 'npm:' + tested[2][0] }
  }], 'npm:' + tested[2][0], '0.0.3'), '清单与安装记录版本不一致时不复用实测结论')
  const pony = tested[1][0]
  ok(inspect('pi.registerCommand("test", {})', pony, '5.4.0', 'npm:' + pony + '@5.4.0').level === 'verified' &&
    inspect(gate, pony, '5.4.0').level !== 'verified' &&
    inspect('pi.registerCommand("test", {})', pony, '5.4.0', './local').level !== 'verified', '精确匹配已安装版本，保留本地冲突，不认证同名本地目录')

  // 2. 源码深度分析 + 推荐过滤方案
  const fullReport = compat.analyzePiPackageCompat({
    source: 'npm:pi-clean-tools',
    manifest: { name: 'pi-clean-tools', pi: { extensions: ['extensions/index.ts'], skills: ['skills'] } },
    files: [{ path: 'extensions/index.ts', content: 'export default (pi) => { pi.registerTool({ name: "hello" }); ctx.ui.select("pick", ["a"]) }' }],
    platform: 'win32'
  })
  ok(fullReport.level === 'likely' && !fullReport.estimated && fullReport.supportedCapabilities.includes('tool') && fullReport.supportedCapabilities.includes('skill'), '纯工具+技能+RPC UI 包静态检查只能判为预计兼容')

  const installed = [{ installed: true, origin: 'npm-pi', installedVersion: '1.0.0', actionTarget: { type: 'pi-package', source: 'npm:pi-clean-tools@1.0.0' }, compat: fullReport }]
  ok(market.installedNpmCompat(installed, 'npm:pi-clean-tools', '1.0.0') === fullReport &&
    !market.installedNpmCompat(installed, 'npm:pi-clean-tools', '2.0.0') &&
    !market.installedNpmCompat(installed, 'npm:another', '1.0.0'), '仅同名同版本的 npm 包复用本地检查')

  const tuiOnlyCode = compat.analyzePiPackageCompat({
    source: 'npm:pi-tui-overlay',
    manifest: { name: 'pi-tui-overlay', pi: { extensions: ['extensions/overlay.ts'] } },
    files: [{ path: 'extensions/overlay.ts', content: 'import { Box } from "@mariozechner/pi-tui"; export default () => ctx.ui.custom(() => new Box())' }],
    platform: 'win32'
  })
  ok(tuiOnlyCode.level === 'tui-only' && tuiOnlyCode.issues.some((i) => i.kind === 'tui-custom-ui'), '纯 pi-tui/ctx.ui.custom 扩展识别为 tui-only')

  const adaptedReport = compat.analyzePiPackageCompat({
    source: 'npm:pi-hybrid-kit',
    manifest: { name: 'pi-hybrid-kit', pi: { extensions: ['extensions/tools.ts', 'extensions/tui-panel.ts'], skills: ['skills'], themes: ['themes/dark.json'] } },
    files: [
      { path: 'extensions/tools.ts', content: 'export default (pi) => { pi.registerTool({ name: "my_tool" }); ctx.ui.setFooter("x"); pi.registerShortcut("ctrl+g", () => {}) }' },
      { path: 'extensions/tui-panel.ts', content: 'import { Box } from "@mariozechner/pi-tui"; ctx.ui.custom(() => new Box())' }
    ],
    platform: 'win32'
  })
  ok(
    adaptedReport.level === 'adapted' &&
    Array.isArray(adaptedReport.recommendedFilter?.themes) &&
    adaptedReport.recommendedFilter.themes.length === 0 &&
    adaptedReport.recommendedFilter.extensions?.includes('!extensions/tui-panel.ts'),
    '混合包识别为 adapted 并自动生成屏蔽 themes 与纯 TUI 扩展的过滤方案'
  )

  // 3. 真实目录扫描与 settings.json 适配写入
  await withTestDir('inkstone-market-compat-', async (dir) => {
    const pkgDir = join(dir, 'pkg')
    await mkdir(join(pkgDir, 'extensions'), { recursive: true })
    await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name: 'demo-pkg', pi: { extensions: ['extensions/a.ts'], themes: ['themes/t.json'] } }))
    await writeFile(join(pkgDir, 'extensions', 'a.ts'), 'export default (pi) => pi.registerCommand("demo", {})')
    const scanned = await piCompat.inspectPiPackageDir(pkgDir, 'npm:demo-pkg', 'win32')
    ok(scanned.level === 'adapted' && scanned.recommendedFilter?.themes?.length === 0, 'inspectPiPackageDir 扫描真实目录并产出适配方案')

    const settingsFile = join(dir, 'settings.json')
    await writeFile(settingsFile, JSON.stringify({ other: true, packages: ['npm:demo-pkg', 'npm:keep-me'] }))
    const applied = await piCompat.applyPiPackageFilter(settingsFile, scanned.recommendedFilter)
    const updated = JSON.parse(await readFile(settingsFile, 'utf8'))
    ok(
      applied.ok &&
      updated.other === true &&
      updated.packages[0]?.source === 'npm:demo-pkg' &&
      Array.isArray(updated.packages[0]?.themes) &&
      updated.packages[0].themes.length === 0 &&
      updated.packages[1] === 'npm:keep-me',
      'applyPiPackageFilter 精准改写目标包为对象过滤语法且保留其他设置'
    )
    const missing = await piCompat.applyPiPackageFilter(settingsFile, { source: 'npm:not-there', themes: [] })
    ok(!missing.ok, '未找到目标包时安全拒绝写入')
  })

  // 4. 智能来源识别
  ok(market.recognizeMarketInput('npm:@foo/pi-bar@1.0.0').kind === 'npm-package', '识别 npm: 来源')
  ok(market.recognizeMarketInput('https://www.npmjs.com/package/pi-zh-cn').source === 'npm:pi-zh-cn', '识别 npmjs 网页链接')
  const gh = market.recognizeMarketInput('https://github.com/anthropics/skills/tree/main')
  ok(gh.kind === 'github-repo' && gh.owner === 'anthropics' && gh.repo === 'skills', '识别 GitHub 仓库链接')
  ok(market.recognizeMarketInput('https://example.com/team/catalog.json').kind === 'catalog-url', '识别远程目录 JSON 链接')
  ok(market.recognizeMarketInput('C:\\Users\\demo\\my-pi-plugin').kind === 'local-path', '识别 Windows 本地目录路径')
  ok(market.recognizeMarketInput('figma design').kind === 'query', '普通文本识别为搜索词')

  // 5. 自定义目录源解析与校验
  const customItems = customCatalog.parseCustomCatalogBody({
    plugins: [
      { id: 'team-mcp', kind: 'mcp', name: 'Team MCP', desc: 'Internal MCP', mcp: { name: 'team-mcp', url: 'https://mcp.example.com/sse' } },
      { id: 'team-pi', kind: 'pi-package', name: 'team-pi-tools', desc: 'Team tools', source: 'npm:team-pi-tools' },
      { id: 'bad-http', kind: 'mcp', name: 'Bad', desc: 'http blocked', mcp: { name: 'bad', url: 'http://insecure.example.com' } }
    ]
  }, { id: 'team', label: 'Team', url: 'https://catalog.example.com/index.json', enabled: true })
  ok(customItems.length === 2 && customItems[0].kind === 'mcp' && customItems[1].kind === 'pi-package' && customItems[1].compat?.level === 'unknown', '自定义目录正确解析安全条目并拒绝非 HTTPS 远程 MCP')

  const { installStoreDom } = await import('./lib/store-test-fixture.mjs')
  installStoreDom({}, { docOverrides: { documentElement: { lang: 'zh-CN' } } })
  const { useStore, launchAiInstall } = await compileInline(`
    export { useStore } from './src/renderer/src/state/store'
    export { launchAiInstall } from './src/renderer/src/features/market/ai-install'
  `, { define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' } })
  const started = Promise.withResolvers(), refresh = Promise.withResolvers()
  useStore.setState({
    activeRunnerId: 'run-A', runners: [{ id: 'run-A', projectId: 'P' }],
    settings: { projects: [{ id: 'P', cwd: 'C:/project' }] },
    newSession: async () => {
      useStore.setState({ session: { sessionId: 'C' }, activeRunnerId: 'run-C' })
      return { ok: true, sessionId: 'C', runId: 'run-C' }
    },
    refreshSessions: () => { started.resolve(); return refresh.promise }
  })
  const installing = launchAiInstall({ item: customItems[1], lang: 'zh-CN', scope: 'project' })
  await Promise.race([started.promise, installing])
  ok(useStore.getState().session?.sessionId === 'C', '安装会话已创建')
  useStore.setState({ session: { sessionId: 'B' }, activeRunnerId: 'run-B' })
  refresh.resolve()
  await installing
  const { editorInject, composerFocus } = useStore.getState()
  ok(!editorInject && !composerFocus.tick, '安装会话刷新期间切到 B，不得向 B 注入安装提示或抢焦点',
    JSON.stringify([editorInject?.mode, editorInject?.text.includes('team-pi-tools'), composerFocus.tick]))

  const normalizedConfig = market.normalizeMarketSourcesConfig({
    enableOfficial: true,
    githubSkillRepos: ['anthropics/skills', 'bad repo', 'anthropics/skills'],
    customCatalogs: [
      { id: 'ok', label: 'OK', url: 'https://example.com/c.json' },
      { id: 'bad', label: 'Bad', url: 'http://example.com/c.json' }
    ]
  })
  ok(normalizedConfig.githubSkillRepos.length === 1 && normalizedConfig.customCatalogs.length === 1, '多源配置规范化去重并拒绝非 HTTPS 源')
})

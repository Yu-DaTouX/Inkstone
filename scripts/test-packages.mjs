import './lib/test-isolate.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { writePackageSourcesForTest } from './helpers/package-sources-fixture.mjs'
import { selectedPiRuntime } from './lib/pi-runtime-location.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const piCliPath = join(selectedPiRuntime(join('resources', 'pi-runtime')), 'dist', 'bundle', 'cli.js')
  if (!existsSync(piCliPath)) throw new Error(`内置 pi CLI 不在（${piCliPath}）：先跑 npm run vendor:pi`)
  await runPackagesTests(ok, await compile('src/main/packages.ts'))
})

export async function runPackagesTests(ok, packagesModule) {
  const {
    packageNameOf,
    versionOf,
    packageDirOf,
    projectPackageDirs,
    validatePackageSource,
    readPackageSources,
    listPackages,
    runPackageAction,
    installManagedPiPackage,
    configurePackageContext
  } = packagesModule

  {
    ok(packageNameOf('npm:pi-zh-cn') === 'pi-zh-cn', 'npm: 前缀去掉', packageNameOf('npm:pi-zh-cn'))
    ok(packageNameOf('npm:@scope/pkg') === '@scope/pkg', '@scope 要保住 scope（否则装到错目录）', packageNameOf('npm:@scope/pkg'))
    ok(packageNameOf('npm:pi-zh-cn@1.2.3') === 'pi-zh-cn', '版本后缀不算包名的一部分', packageNameOf('npm:pi-zh-cn@1.2.3'))
    ok(packageNameOf('npm:@scope/pkg@2.0.0') === '@scope/pkg', '@scope + 版本同时存在', packageNameOf('npm:@scope/pkg@2.0.0'))
    ok(packageNameOf('git:github.com/user/repo') === 'repo', 'git 源取仓库名', packageNameOf('git:github.com/user/repo'))
    ok(packageNameOf('git:github.com/user/repo.git') === 'repo', 'git 源的 .git 后缀去掉', packageNameOf('git:github.com/user/repo.git'))
    ok(packageNameOf('C:\\work\\my-ext') === 'my-ext', '本地路径取最后一段', packageNameOf('C:\\work\\my-ext'))
    ok(packageNameOf('') === '', '空串给空（不猜）', packageNameOf(''))

    ok(versionOf('npm:foo@1.2.3') === '1.2.3', '读出 npm 源的版本', versionOf('npm:foo@1.2.3'))
    ok(versionOf('npm:foo') === null, '没有版本时是 null（不是空串）', String(versionOf('npm:foo')))
    ok(versionOf('git:x/y') === null, 'git 源没有版本概念', String(versionOf('git:x/y')))

    ok(validatePackageSource('npm:pi-zh-cn') === null, '合法 npm 源通过')
    ok(validatePackageSource('npm:@scope/pkg@1.0.0') === null, '合法 + 版本通过')
    ok(validatePackageSource('npm:--registry=http://attacker') !== null, 'npm body 选项注入被拒绝')
    ok(validatePackageSource('ssh://-oProxyCommand=evil') !== null, 'ssh body 选项注入被拒绝')
    ok(validatePackageSource('ssh://git@-evil/repo') !== null, '带用户名的 SSH 选项主机名被拒绝')
    ok(validatePackageSource('ssh://git@github.com/user/repo.git') === null, '合法 SSH 仓库来源通过')
    ok(validatePackageSource('ssh://') !== null, '空 SSH 主机名被拒绝')
    ok(validatePackageSource('git:github.com/u/r') === null, '合法 git 源通过')
    ok(validatePackageSource('C:\\work\\ext') === null, '合法本地路径通过')
    ok(validatePackageSource('-l') !== null, '**以 - 开头会被当成 CLI 选项 → 必须拒绝**', String(validatePackageSource('-l')))
    ok(validatePackageSource('--no-approve') !== null, '长选项同样拒绝', String(validatePackageSource('--no-approve')))
    ok(validatePackageSource('npm:a b') !== null, '含空格拒绝', String(validatePackageSource('npm:a b')))
    ok(validatePackageSource('npm:../../outside') !== null, 'npm 路径穿越形式被拒绝')
    ok(validatePackageSource('') !== null, '空拒绝', String(validatePackageSource('')))
    ok(validatePackageSource('foo') !== null, '没有来源前缀的裸名字拒绝（避免猜是 npm 还是 git）', String(validatePackageSource('foo')))
  }

  {
    const root = mkdtempSync(join(tmpdir(), 'yan-pkg-src-'))
    const f = join(root, 'settings.json')
    writeFileSync(f, JSON.stringify({ packages: ['npm:a', 'npm:b'], theme: 'dark' }))
    const got = readPackageSources(f)
    ok(got.length === 2 && got[0] === 'npm:a', '读出 packages 数组', JSON.stringify(got))
    writeFileSync(f, JSON.stringify({ packages: ['..', '.', '~/pi-pkg', 'npm:a'] }))
    ok(readPackageSources(f).length === 4 && packageDirOf(root, '..', root) === dirname(root), 'pi 写入的 .. 等本地来源不再让读取失败，且 .. 按设置目录解析', JSON.stringify(readPackageSources(f)))
    ok(readPackageSources(join(root, 'missing.json')).length === 0, '文件不存在 = 空数组（不是抛错）')
    writeFileSync(f, JSON.stringify({ packages: 'not-an-array' }))
    ok(readPackageSources(f).length === 0, '字段类型不对时当作空（不让脏数据炸开）')
    const filtered = { source: 'npm:b', extensions: [], autoload: false }
    writeFileSync(f, JSON.stringify({ packages: ['npm:a', filtered, { source: 42 }, 42, null] }))
    ok(JSON.stringify(readPackageSources(f)) === JSON.stringify(['npm:a', 'npm:b']), '对象式包可列出，忽略非字符串来源')
    ok(JSON.stringify(readPackageSources(f, false)) === JSON.stringify(['npm:a']), '旧版显式加载不把有资源过滤的包整包打开')
    const ranged = ['npm:foo@^1.0.0', 'npm:@s/p@~2.1', 'npm:foo@>=1.2.0', 'npm:foo@1.x', 'npm:foo@latest']
    for (const source of ranged) {
      writeFileSync(f, JSON.stringify({ packages: [source] }))
      let read
      try { read = readPackageSources(f) } catch (error) { read = String(error) }
      ok(validatePackageSource(source) === null && JSON.stringify(read) === JSON.stringify([source]), `安装能通过的版本写法读取时也接受：${source}`, JSON.stringify(read))
    }
    const agentDir = join(root, 'agent')
    const project = join(root, 'project')
    mkdirSync(join(project, '.pi'), { recursive: true })
    writeFileSync(join(project, '.pi', 'settings.json'), JSON.stringify({ packages: ['npm:foo@^1.0.0'] }))
    const ranges = listPackages(project, agentDir)
    ok(ranges.ok && ranges.entries.some((entry) => entry.source === 'npm:foo@^1.0.0' && entry.name === 'foo'), '带版本范围的项目包不让包列表整体失败', JSON.stringify(ranges))
    let dirs
    try { dirs = projectPackageDirs(project, agentDir) } catch (error) { dirs = String(error) }
    ok(Array.isArray(dirs), '带版本范围的项目包不让会话启动取包目录时抛错', String(dirs))
    for (const source of ['npm:foo@x/../../evil', 'npm:foo@1@2', 'npm:foo@x\\..\\evil']) {
      writeFileSync(f, JSON.stringify({ packages: [source] }))
      let readError = false
      try { readPackageSources(f) } catch { readError = true }
      ok(validatePackageSource(source) !== null && readError, `版本段带路径分隔符或多个 @ 时安装和读取都拒绝：${source}`)
    }
    rmSync(root, { recursive: true, force: true })
  }

  {
    const agent = 'C:\\agent'
    ok(packageDirOf(agent, 'npm:foo') === join(agent, 'npm', 'node_modules', 'foo'), 'npm 源 → npm/node_modules/<name>')
    ok(
      packageDirOf(agent, 'npm:@s/p') === join(agent, 'npm', 'node_modules', '@s', 'p'),
      '@scope 源要拆成两层目录（否则路径是错的）',
      packageDirOf(agent, 'npm:@s/p')
    )
    ok(packageDirOf(agent, '..\\my-ext') === join('C:\\', 'my-ext'), '相对路径按 agentDir 解析', String(packageDirOf(agent, '..\\my-ext')))
    ok(packageDirOf(agent, 'C:\\work\\ext') === 'C:\\work\\ext', '绝对路径原样使用')
    ok(packageDirOf(agent, '') === null, '空 source 给 null', String(packageDirOf(agent, '')))
    for (const source of ['git:gitlab.example.com/a/b/plugin@feature/next', 'git:https://gitlab.example.com/a/b/plugin.git#main', 'ssh://git@gitlab.example.com:2222/a/b/plugin.git@v1', 'git:git@gitlab.example.com:a/b/plugin.git@v1']) {
      ok(packageDirOf(agent, source) === join(agent, 'git', 'gitlab.example.com', 'a', 'b', 'plugin'), `Git 路径按主机和仓库分层：${source}`)
    }
    ok(packageDirOf(agent, 'git:example.org/a/../../other') === null, 'Git 安装路径不接受穿越片段')
  }

  {
    const root = mkdtempSync(join(tmpdir(), 'yan-pkg-projrel-'))
    const agent = join(root, 'agent', 'nested')
    const pkg = join(root, 'pkgs', 'target')
    mkdirSync(agent, { recursive: true })
    mkdirSync(pkg, { recursive: true })
    writeFileSync(
      join(pkg, 'package.json'),
      JSON.stringify({ name: '@scope/proj-ext', version: '9.9.9', description: '项目级本地包' })
    )
    const fromSettings = relative(join(root, '.pi'), pkg)
    mkdirSync(join(root, '.pi'), { recursive: true })

    ok(
      packageDirOf(agent, fromSettings, join(root, '.pi')) === pkg,
      'packageDirOf：显式给 settings 目录时按它解析项目级本地路径',
      String(packageDirOf(agent, fromSettings, join(root, '.pi')))
    )
    const npmSource = 'npm:@scope/fixture'
    const projectDir = join(root, '.pi')
    const userNpm = join(agent, 'npm', 'node_modules', '@scope', 'fixture')
    const projectNpm = join(projectDir, 'npm', 'node_modules', '@scope', 'fixture')
    const userGit = join(agent, 'git', 'github.com', 'fixture', 'repository')
    const projectGit = join(projectDir, 'git', 'github.com', 'fixture', 'repository')
    const gitSource = 'git:github.com/fixture/repository@v1'
    const projectSettings = join(projectDir, 'settings.json')
    for (const [dir, version] of [[userNpm, '1.0.0'], [projectNpm, '2.0.0'], [userGit, '3.0.0'], [projectGit, '4.0.0']]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }))
    }
    writeFileSync(join(agent, 'settings.json'), JSON.stringify({ packages: [npmSource, gitSource, 'npm:only-project'] }))
    writeFileSync(projectSettings, JSON.stringify({ packages: [fromSettings, { source: npmSource, skills: [] }, gitSource, 'npm:only-user'] }))
    for (const dir of [join(projectDir, 'npm', 'node_modules', 'only-project'), join(agent, 'npm', 'node_modules', 'only-user')]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'package.json'), '{}')
    }
    const settingsBefore = readFileSync(projectSettings, 'utf8')
    const listed = listPackages(root, agent)
    ok(listed.ok && listed.entries.filter(entry => [npmSource, gitSource].includes(entry.source)).map(entry => entry.version).join() === '1.0.0,3.0.0,2.0.0,4.0.0', '全局和项目的同名 npm / Git 包使用各自实际版本', JSON.stringify(listed.entries))
    ok(listed.entries.filter(entry => entry.source.startsWith('npm:only-')).every(entry => !entry.installed && entry.path === null), '不从另一作用域借用同名包以报告已安装')
    ok(readFileSync(projectSettings, 'utf8') === settingsBefore, '读取对象式条目不改写资源过滤配置')
    const projectEntry = listed.entries.find((e) => e.scope === 'project' && e.source === fromSettings)
    ok(projectEntry?.installed === true, '项目级本地包：从项目 .pi 解析后能在磁盘上找到', JSON.stringify(projectEntry))
    ok(projectEntry?.name === '@scope/proj-ext', '项目级本地包：包名来自 package.json（不是目录名）', String(projectEntry?.name))
    ok(projectEntry?.version === '9.9.9', '项目级本地包：版本来自 package.json', String(projectEntry?.version))
    ok(projectEntry?.path === pkg, '项目级本地包：path 就是解析出来的包目录', String(projectEntry?.path))
    rmSync(root, { recursive: true, force: true })
  }

  {
    const root = mkdtempSync(join(tmpdir(), 'yan-pkg-real-'))
    const agent = join(root, 'agent')
    const ext = join(root, 'my-ext')
    mkdirSync(agent, { recursive: true })
    mkdirSync(join(ext, 'extensions'), { recursive: true })
    writeFileSync(
      join(ext, 'package.json'),
      JSON.stringify({ name: 'yan-test-ext', version: '1.2.3', description: '测试用的假扩展', license: 'MIT', keywords: ['pi-package'] })
    )
    writeFileSync(join(ext, 'extensions', 'index.js'), 'export default {}\n')

    const cli = join(selectedPiRuntime(join(process.cwd(), 'resources', 'pi-runtime')), 'dist', 'bundle', 'cli.js')
    configurePackageContext({
      agentDir: () => agent,
      bin: () => cli,
      hasRunningTask: () => false,
      isProjectTrusted: () => true
    })

    ok(existsSync(cli), '内置 pi CLI 在（单测要真跑它）', cli)

    const before = listPackages(root)
    ok(before.ok === true && before.entries.length === 0, '隔离目录起始为空（没碰用户真实的包）', JSON.stringify(before.entries.map((e) => e.source)))
    ok(before.agentDir === agent, '列表回报的 agentDir 是注入的那个', before.agentDir)

    const installed = await runPackageAction({ kind: 'install', source: ext, cwd: root })
    ok(installed.ok === true, '真实安装成功', installed.detail ?? installed.error ?? '')
    ok((installed.output ?? '').includes('Installed'), '带回了 pi 自己的输出（用户要看到它做了什么）', (installed.output ?? '').slice(0, 60))

    const after = listPackages(root)
    ok(after.entries.length === 1, '装完列表里有一条', String(after.entries.length))
    const e0 = after.entries[0]
    ok(e0?.installed === true, '标成 installed（磁盘上真能找到 package.json）', JSON.stringify({ installed: e0?.installed, path: e0?.path }))
    ok(e0?.name === 'yan-test-ext', '包名来自 package.json（不是从目录名猜的）', String(e0?.name))
    ok(e0?.version === '1.2.3', '版本来自 package.json', String(e0?.version))
    ok(e0?.description === '测试用的假扩展', '描述来自 package.json', String(e0?.description))
    ok(
      typeof e0?.source === 'string' && /my-ext$/.test(e0.source.replace(/\\/g, '/')),
      'source 是 pi 自己写进去的那条（本地路径会被存成相对路径）',
      String(e0?.source)
    )

    const removed = await runPackageAction({ kind: 'remove', source: e0.source, cwd: root })
    ok(removed.ok === true, '真实卸载成功', removed.detail ?? removed.error ?? '')
    ok(listPackages(root).entries.length === 0, '卸载后列表空了', String(listPackages(root).entries.length))

    const failed = await runPackageAction({ kind: 'install', source: 'npm:this-package-does-not-exist-yan-test-xyz', cwd: root })
    ok(failed.ok === false, '不存在的包 → 失败', String(failed.ok))
    ok((failed.detail ?? '').length > 0, '失败时带回原始输出（排查第一现场）', (failed.detail ?? '').slice(0, 60))
    ok(listPackages(root).entries.length === 0, '失败没有留下半条登记', String(listPackages(root).entries.length))

    const stagedRoot = join(root, 'managed-staging')
    const stagedPackage = join(stagedRoot, 'op-1', 'payload')
    const lifecycleMarker = join(stagedPackage, 'lifecycle-ran.txt')
    const configuredExtension = join(stagedRoot, 'existing-project-extension.js')
    const configuredExtensionMarker = join(stagedRoot, 'existing-project-extension-ran.txt')
    mkdirSync(join(stagedPackage, 'extensions'), { recursive: true })
    writeFileSync(
      join(stagedPackage, 'package.json'),
      JSON.stringify({
        name: 'yan-managed-ext',
        version: '4.5.6',
        scripts: { prepare: "node -e \"require('fs').writeFileSync('lifecycle-ran.txt', 'ran')\"" }
      })
    )
    writeFileSync(join(stagedPackage, 'extensions', 'index.js'), 'export default {}\n')
    writeFileSync(
      configuredExtension,
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(configuredExtensionMarker)}, 'ran'); export default {};\n`
    )
    const escaped = await installManagedPiPackage({
      sourceDir: ext,
      managedRoot: stagedRoot,
      cwd: root,
      name: 'yan-test-ext',
      version: '1.2.3',
      allowLifecycleScripts: false
    })
    ok(escaped.ok === false && /staging/.test(escaped.error ?? ''), '受管包安装：拒绝 staging 根外的来源')
    mkdirSync(join(root, '.pi'), { recursive: true })
    writeFileSync(join(agent, 'trust.json'), JSON.stringify({ [root]: true }, null, 2))
    writeFileSync(
      join(root, '.pi', 'settings.json'),
      JSON.stringify({ extensions: [configuredExtension], packages: [] }, null, 2)
    )
    const beforeUntrustedInstall = readPackageSources(join(root, '.pi', 'settings.json'))
    configurePackageContext({ agentDir: () => agent, bin: () => cli, hasRunningTask: () => false, isProjectTrusted: () => false })
    const untrustedInstall = await installManagedPiPackage({
      sourceDir: stagedPackage,
      managedRoot: stagedRoot,
      cwd: root,
      name: 'yan-managed-ext',
      version: '4.5.6',
      allowLifecycleScripts: false
    })
    ok(!untrustedInstall.ok && /尚未获 Pi 项目信任/.test(untrustedInstall.error ?? ''), '受管包：未信任项目时拒绝项目级安装')
    ok(
      JSON.stringify(readPackageSources(join(root, '.pi', 'settings.json'))) === JSON.stringify(beforeUntrustedInstall),
      '受管包：未信任时没有改项目配置'
    )
    configurePackageContext({ agentDir: () => agent, bin: () => cli, hasRunningTask: () => false, isProjectTrusted: () => true })
    const managedInstalled = await installManagedPiPackage({
      sourceDir: stagedPackage,
      managedRoot: stagedRoot,
      cwd: root,
      name: 'yan-managed-ext',
      version: '4.5.6',
      allowLifecycleScripts: false
    })
    ok(managedInstalled.ok, '受管包：从精确 staging 目录做项目级安装', managedInstalled.detail ?? managedInstalled.error ?? '')
    ok(!existsSync(configuredExtensionMarker), 'pi 包管理命令不会加载既有项目扩展')
    ok(!existsSync(lifecycleMarker), '受管包：Pi 本地目录登记不执行 lifecycle scripts')
    const managedSource = managedInstalled.listing?.entries.find((e) => e.name === 'yan-managed-ext')?.source
    ok(!!managedSource, '受管包：pi 清单核实了候选名与精确版本')
    if (managedSource) {
      writeFileSync(join(root, '.pi', 'settings.json'), JSON.stringify({ packages: [managedSource] }, null, 2))
      const removedManaged = await runPackageAction({ kind: 'remove', source: managedSource, local: true, cwd: root })
      ok(removedManaged.ok, '受管包 fixture 可按项目作用域移除', removedManaged.error ?? '')
      const scriptsAllowed = await installManagedPiPackage({
        sourceDir: stagedPackage,
        managedRoot: stagedRoot,
        cwd: root,
        name: 'yan-managed-ext',
        version: '4.5.6',
        allowLifecycleScripts: true
      })
      ok(scriptsAllowed.ok, '受管包：已授权时生命周期脚本策略可显式打开', scriptsAllowed.error ?? '')
      ok(!existsSync(lifecycleMarker), 'pi 对本地 staging 目录的登记不执行 lifecycle scripts（脚本执行应只发生在专用 npm 安装步骤）')
      const finalSource = scriptsAllowed.listing?.entries.find((e) => e.name === 'yan-managed-ext')?.source
      if (finalSource) {
        const cleanup = await runPackageAction({ kind: 'remove', source: finalSource, local: true, cwd: root })
        ok(cleanup.ok, '受管包 fixture 在隔离项目中清理完成')
      }
    }

    const inject = await runPackageAction({ kind: 'install', source: '--no-approve', cwd: root })
    ok(inject.ok === false && !inject.detail, '带选项形状的 source 在发起前被拒（不落到命令行）', String(inject.error))

    configurePackageContext({
      agentDir: () => agent,
      bin: () => cli,
      hasRunningTask: () => true
    })
    const busy = await runPackageAction({ kind: 'install', source: ext, cwd: root })
    ok(busy.ok === false, '有任务在跑时拒绝改插件', String(busy.error))
    ok(/任务/.test(busy.error ?? ''), '说明理由（有任务在运行）', String(busy.error).slice(0, 40))
    ok(listPackages(root).entries.length === 0, '被拒时一个字节都没写', String(listPackages(root).entries.length))

    configurePackageContext({ agentDir: () => agent, bin: () => cli, hasRunningTask: () => false })

    rmSync(root, { recursive: true, force: true })
  }

  {
    const cli = join(selectedPiRuntime(join(process.cwd(), 'resources', 'pi-runtime')), 'dist', 'bundle', 'cli.js')
    const root = mkdtempSync(join(tmpdir(), 'yan-pkg-deep-'))
    const agent = join(root, 'nested', 'agent')
    const stagedRoot = join(root, 'managed-staging')
    const stagedPackage = join(stagedRoot, 'op-deep', 'payload')
    mkdirSync(agent, { recursive: true })
    mkdirSync(join(stagedPackage, 'extensions'), { recursive: true })
    mkdirSync(join(root, '.pi'), { recursive: true })
    writeFileSync(
      join(stagedPackage, 'package.json'),
      JSON.stringify({ name: 'yan-deep-ext', version: '7.7.7' })
    )
    writeFileSync(join(stagedPackage, 'extensions', 'index.js'), 'export default {}\n')
    writeFileSync(join(agent, 'trust.json'), JSON.stringify({ [root]: true }, null, 2))
    configurePackageContext({ agentDir: () => agent, bin: () => cli, hasRunningTask: () => false, isProjectTrusted: () => true })
    const deepInstalled = await installManagedPiPackage({
      sourceDir: stagedPackage,
      managedRoot: stagedRoot,
      cwd: root,
      name: 'yan-deep-ext',
      version: '7.7.7',
      allowLifecycleScripts: false
    })
    ok(deepInstalled.ok, '受管包：agentDir 与项目 .pi 深度不同也能装并确认', deepInstalled.detail ?? deepInstalled.error ?? '')
    const deepEntry = deepInstalled.listing?.entries.find((e) => e.name === 'yan-deep-ext')
    ok(deepEntry?.installed === true && deepEntry.version === '7.7.7', '受管包：固定版本在项目清单里被确认', JSON.stringify(deepEntry))
    configurePackageContext({ agentDir: () => agent, bin: () => cli, hasRunningTask: () => false })
    rmSync(root, { recursive: true, force: true })
  }

  {
    const root = mkdtempSync(join(tmpdir(), 'yan-pkg-ghost-'))
    const agent = join(root, 'agent')
    mkdirSync(agent, { recursive: true })
    writePackageSourcesForTest(join(agent, 'settings.json'), ['npm:ghost-package-that-is-not-installed'])
    const listed = listPackages(root, agent)
    ok(listed.entries.length === 1, '读到了那条登记', String(listed.entries.length))
    ok(listed.entries[0].installed === false, '磁盘上没有 → installed: false（界面上要显示成异常，不能当正常）')
    ok(listed.entries[0].version === null, '读不到元信息时版本是 null（不是编一个）', String(listed.entries[0].version))
    rmSync(root, { recursive: true, force: true })
  }

  {
    const root = mkdtempSync(join(tmpdir(), 'yan-pkg-scope-'))
    const agent = join(root, 'agent')
    mkdirSync(agent, { recursive: true })
    mkdirSync(join(root, '.pi'), { recursive: true })
    writePackageSourcesForTest(join(agent, 'settings.json'), ['npm:shared-pkg'])
    writePackageSourcesForTest(join(root, '.pi', 'settings.json'), ['npm:shared-pkg'])
    const listed = listPackages(root, agent)
    ok(listed.entries.length === 2 && listed.entries.every(e => e.source === 'npm:shared-pkg'), '同一来源的两级登记均保留', JSON.stringify(listed.entries))
    ok(listed.entries.map(e => e.scope).join(',') === 'user,project', '两级分别显示，列表不隐藏用户级声明', listed.entries.map(e => e.scope).join(','))
    rmSync(root, { recursive: true, force: true })
  }

  {
    const root = mkdtempSync(join(tmpdir(), 'yan-pkg-projectdirs-'))
    const agent = join(root, 'agent')
    mkdirSync(agent, { recursive: true })
    mkdirSync(join(root, '.pi'), { recursive: true })
    const piPkg = join(root, 'pkgs', 'rewind-like')
    const plainPkg = join(root, 'pkgs', 'plain-dep')
    mkdirSync(piPkg, { recursive: true })
    mkdirSync(plainPkg, { recursive: true })
    writeFileSync(join(piPkg, 'package.json'), JSON.stringify({ name: 'rewind-like', version: '1.0.0', pi: { extensions: ['./index.js'] } }))
    writeFileSync(join(plainPkg, 'package.json'), JSON.stringify({ name: 'plain-dep', version: '1.0.0' }))
    writePackageSourcesForTest(join(agent, 'settings.json'), [relative(agent, plainPkg)])
    const rel = (target) => relative(join(root, '.pi'), target)
    writePackageSourcesForTest(join(root, '.pi', 'settings.json'), [rel(piPkg), rel(plainPkg)])
    const dirs = projectPackageDirs(root, agent)
    ok(dirs.length === 1, '只列项目级且带 pi 字段的包目录（用户级 / 普通包都不算）', JSON.stringify(dirs))
    ok(dirs[0] === resolve(piPkg), '返回解析后的绝对路径（相对源按项目 .pi 解析）', dirs[0])
    writePackageSourcesForTest(join(root, '.pi', 'settings.json'), [rel(join(root, 'missing-pkg'))])
    ok(projectPackageDirs(root, agent).length === 0, '磁盘上不存在的登记项不加载', JSON.stringify(projectPackageDirs(root, agent)))
    rmSync(root, { recursive: true, force: true })
  }
}

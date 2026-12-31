import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { build } from 'esbuild'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

const assertEqual = (ok, actual, expected, label) => ok(JSON.stringify(actual) === JSON.stringify(expected), label)

await runSuite(import.meta.url, async (ok) => {
  await build({ entryPoints: ['src/main/pi-custom/instructions.ts'], outfile: 'out/test/pi-custom-instructions.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  await build({ entryPoints: ['src/main/pi-custom/package-components.ts'], outfile: 'out/test/pi-custom-pkg-comp.mjs', bundle: true, platform: 'node', format: 'esm', external: ['proper-lockfile'], logLevel: 'silent' })
  await build({ entryPoints: ['src/main/pi-custom/local-assets.ts'], outfile: 'out/test/pi-custom-local.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  await build({ entryPoints: ['src/main/pi-custom/effective-stack.ts'], outfile: 'out/test/pi-custom-stack.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })

  const instr = await import(pathToFileURL('out/test/pi-custom-instructions.mjs').href)
  const pkgComp = await import(pathToFileURL('out/test/pi-custom-pkg-comp.mjs').href)
  const local = await import(pathToFileURL('out/test/pi-custom-local.mjs').href)
  const stack = await import(pathToFileURL('out/test/pi-custom-stack.mjs').href)

  await withTestDir('pi-custom-', async (dir) => {
    const agentDir = join(dir, 'agent')
    const dataDir = join(dir, 'yan')
    const projectDir = join(dir, 'proj')
    await mkdir(agentDir, { recursive: true })
    await mkdir(dataDir, { recursive: true })
    await mkdir(projectDir, { recursive: true })

    // 1. 4 层指令读写、乐观并发冲突检测与清空删除
    const saveAppend = await instr.saveInstructionLayer('global-append', '# Append rule\nAlways concise.', null, projectDir, agentDir)
    ok(saveAppend.ok && existsSync(join(agentDir, 'APPEND_SYSTEM.md')), '全局 APPEND_SYSTEM.md 创建成功')

    const conflict = await instr.saveInstructionLayer('global-append', 'stale', null, projectDir, agentDir)
    ok(!conflict.ok, '并发修改冲突时拒绝覆盖 APPEND_SYSTEM.md')

    const readBack = await instr.readInstructionLayer('global-append', projectDir, agentDir)
    ok(readBack.ok && readBack.content?.includes('Always concise.'), 'readInstructionLayer 正确回读内容')

    const saveProjSys = await instr.saveInstructionLayer('project-system', 'Custom base prompt', null, projectDir, agentDir)
    ok(saveProjSys.ok && existsSync(join(projectDir, '.pi', 'SYSTEM.md')), '项目 .pi/SYSTEM.md 创建成功')

    const layerOf = async (id, trusted = true) => (await instr.listInstructionLayers(projectDir, agentDir, trusted)).find((l) => l.id === id)
    ok((await layerOf('project-system')).effective && !(await layerOf('project-system', false)).effective, '未受信任项目的 .pi/SYSTEM.md 标为未生效')
    await writeFile(join(projectDir, '.pi', 'APPEND_SYSTEM.md'), 'project append\n')
    ok(!(await layerOf('global-append')).effective && (await layerOf('global-append', false)).effective, '受信任项目的 APPEND_SYSTEM.md 取代全局文件，未受信任时全局仍生效')
    await instr.saveInstructionLayer('project-append', '', 'project append\n', projectDir, agentDir)

    // 1b. AGENTS.md：与 pi 相同的候选顺序、上级目录与 worktree 遮蔽
    const nested = join(projectDir, 'packages', 'app')
    await mkdir(nested, { recursive: true })
    await writeFile(join(nested, 'CLAUDE.md'), 'claude rules')
    ok(basename(instr.resolveInstructionPath('project-agents', nested, agentDir)) === 'CLAUDE.md', '没有 AGENTS.md 时读取 CLAUDE.md')
    await writeFile(join(nested, 'AGENTS.md'), '\n# 项目约定\n\n正文')
    await writeFile(join(projectDir, 'AGENTS.md'), '# 上级约定')
    const nestedLayer = (await instr.listInstructionLayers(nested, agentDir)).find((l) => l.id === 'project-agents')
    ok(nestedLayer.exists && nestedLayer.fileName === 'AGENTS.md' && nestedLayer.preview === '项目约定' && nestedLayer.effective, '读到项目 AGENTS.md，首个非空行作为预览')
    ok((await instr.listInheritedInstructions(nested, agentDir)).some((l) => l.path === join(projectDir, 'AGENTS.md')), '列出 pi 会一并读取的上级目录 AGENTS.md')
    await writeFile(join(nested, 'AGENTS.override.md'), 'override')
    ok(basename(instr.resolveInstructionPath('project-agents', nested, agentDir)) === 'AGENTS.override.md', 'AGENTS.override.md 优先')
    ok(basename(instr.resolveInstructionPath('project-agents', join(dir, 'none'), agentDir)) === 'AGENTS.md', '都不存在时新建 AGENTS.md')

    const mainGit = join(projectDir, '.git')
    const tree = join(projectDir, '.trees', 'feat')
    await mkdir(join(mainGit, 'worktrees', 'feat'), { recursive: true })
    await mkdir(tree, { recursive: true })
    await writeFile(join(mainGit, 'worktrees', 'feat', 'commondir'), '../..\n')
    await writeFile(join(tree, '.git'), `gitdir: ${join(mainGit, 'worktrees', 'feat')}\n`)
    const inheritsMain = async () => (await instr.listInheritedInstructions(tree, agentDir)).some((l) => l.path === join(projectDir, 'AGENTS.md'))
    ok(await inheritsMain(), 'worktree 自己没有指令文件时继承主仓库的')
    await writeFile(join(tree, 'AGENTS.md'), 'worktree rules')
    ok(!await inheritsMain(), 'worktree 自带 AGENTS.md 时不再重复读取主仓库的同名文件')

    const cleared = await instr.saveInstructionLayer('project-system', '   ', 'Custom base prompt\n', projectDir, agentDir)
    ok(cleared.ok && !existsSync(join(projectDir, '.pi', 'SYSTEM.md')), '清空指令内容后自动移除文件')

    // 2. pi 包组件级扫描与裁剪写回 settings.json
    const pkgDir = join(agentDir, 'npm', 'node_modules', 'pi-sample-kit')
    await mkdir(join(pkgDir, 'extensions'), { recursive: true })
    await mkdir(join(pkgDir, 'skills', 'code-review'), { recursive: true })
    await mkdir(join(pkgDir, 'prompts'), { recursive: true })
    await mkdir(join(pkgDir, 'themes'), { recursive: true })
    await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name: 'pi-sample-kit', version: '1.0.0' }))
    await writeFile(join(pkgDir, 'extensions', 'tool-a.ts'), 'export default function() {}')
    await writeFile(join(pkgDir, 'extensions', 'tui-only.ts'), 'export default function() {}')
    await writeFile(join(pkgDir, 'skills', 'code-review', 'SKILL.md'), '---\nname: code-review\ndescription: review\n---\n')
    await writeFile(join(pkgDir, 'prompts', 'daily.md'), 'Daily summary')
    await writeFile(join(pkgDir, 'themes', 'dark.json'), '{}')
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ packages: ['npm:pi-sample-kit'] }, null, 2))

    const comps1 = await pkgComp.listPiPackageComponents('npm:pi-sample-kit', 'user', projectDir, agentDir)
    ok(
      comps1.ok &&
      comps1.items.length === 5 &&
      comps1.items.every((i) => i.enabled) &&
      !comps1.filtered,
      'listPiPackageComponents 自动扫描包内 extensions / skills / prompts / themes'
    )

    const savedFilter = await pkgComp.savePiPackageComponents({
      source: 'npm:pi-sample-kit',
      scope: 'user',
      cwd: projectDir,
      filter: { source: 'npm:pi-sample-kit', extensions: ['extensions/tool-a.ts'], themes: [] }
    }, agentDir)
    ok(savedFilter.ok, 'savePiPackageComponents 成功将组件裁剪写回 settings.json')

    const comps2 = await pkgComp.listPiPackageComponents('npm:pi-sample-kit', 'user', projectDir, agentDir)
    ok(
      comps2.filtered &&
      comps2.items.find((i) => i.path === 'extensions/tool-a.ts')?.enabled === true &&
      comps2.items.find((i) => i.path === 'extensions/tui-only.ts')?.enabled === false &&
      comps2.items.find((i) => i.path === 'themes/dark.json')?.enabled === false &&
      comps2.items.find((i) => i.category === 'skills')?.enabled === true,
      '重新读取组件状态准确反映裁剪结果（仅关闭 tui-only 与 theme，保留 tool-a 与 skill）'
    )

    const collapsed = await pkgComp.savePiPackageComponents({
      source: 'npm:pi-sample-kit',
      scope: 'user',
      cwd: projectDir,
      filter: { source: 'npm:pi-sample-kit' },
      collapseToString: true
    }, agentDir)
    const rawSettings = JSON.parse(await readFile(join(agentDir, 'settings.json'), 'utf8'))
    ok(collapsed.ok && rawSettings.packages[0] === 'npm:pi-sample-kit', '全选恢复时折叠回原生字符串简写')

    // 清单声明过资源时只列清单内的；+ / - / ! 与未知字段
    const strictDir = join(agentDir, 'npm', 'node_modules', 'pi-strict')
    await mkdir(join(strictDir, 'src'), { recursive: true })
    await mkdir(join(strictDir, 'skills', 'unlisted'), { recursive: true })
    await writeFile(join(strictDir, 'package.json'), JSON.stringify({ name: 'pi-strict', pi: { extensions: ['./src', '!src/dev.ts'] } }))
    for (const name of ['a.ts', 'b.ts', 'dev.ts']) await writeFile(join(strictDir, 'src', name), '')
    await writeFile(join(strictDir, 'skills', 'unlisted', 'SKILL.md'), '')
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ theme: 'x', packages: ['npm:pi-sample-kit', { source: 'npm:pi-strict', note: 'keep', extensions: ['-src/b.ts'] }] }))
    const strict = await pkgComp.listPiPackageComponents('npm:pi-strict', 'user', projectDir, agentDir)
    ok(strict.items.map((i) => `${i.path}:${i.enabled}`).join() === 'src/a.ts:true,src/b.ts:false', '只列清单声明的组件，并识别 - 停用')
    await pkgComp.savePiPackageComponents({ source: 'npm:pi-strict', scope: 'user', cwd: projectDir, filter: { source: 'npm:pi-strict', extensions: ['src/b.ts'] } }, agentDir)
    const strictRaw = JSON.parse(await readFile(join(agentDir, 'settings.json'), 'utf8'))
    ok(strictRaw.theme === 'x' && strictRaw.packages[1].note === 'keep' && strictRaw.packages[1].extensions.join() === 'src/b.ts', '保存组件选择时保留其他设置与未知字段')

    // 3. 本地单文件扩展与 Skill 脚手架 + 启停切换 + 路径逃逸拦截
    const extRes = await local.createLocalExtension({ scope: 'global', cwd: projectDir, name: 'quick-note', description: 'Quick note cmd' }, agentDir)
    ok(extRes.ok && existsSync(join(agentDir, 'extensions', 'quick-note.ts')), '成功生成本地 .ts 扩展模板')

    const disableRes = await local.toggleLocalExtension(extRes.path, false, projectDir, agentDir)
    ok(disableRes.ok && existsSync(join(agentDir, 'extensions', 'quick-note.ts.disabled')), '停用本地扩展通过 .disabled 后缀安全保留文件')

    const enableRes = await local.toggleLocalExtension(disableRes.path, true, projectDir, agentDir)
    ok(enableRes.ok && existsSync(join(agentDir, 'extensions', 'quick-note.ts')), '重新启用本地扩展恢复原文件名')

    const escapeRes = await local.toggleLocalExtension(join(dir, 'outside.ts'), false, projectDir, agentDir)
    ok(!escapeRes.ok, '拒绝切换 pi 扩展目录之外的任意文件')

    const skillRes = await local.createLocalSkill({ scope: 'project', cwd: projectDir, name: 'release-check', description: 'Release check' }, agentDir)
    ok(skillRes.ok && existsSync(join(projectDir, '.pi', 'skills', 'release-check', 'SKILL.md')), '成功在项目 .pi/skills 生成本地 Skill 模板')

    const digit = await local.createLocalExtension({ scope: 'global', name: '2fa', description: '第一行\nthrow new Error()' }, agentDir)
    const digitText = await readFile(digit.path, 'utf8')
    ok(!/^throw/m.test(digitText) && await build({ stdin: { contents: digitText, loader: 'ts' }, write: false, logLevel: 'silent' }).then(() => true, () => false), '数字开头的名称和多行说明也能生成合法代码')
    const yaml = await local.createLocalSkill({ scope: 'global', name: 'colon', description: '用于: "发版"' }, agentDir)
    ok((await readFile(yaml.path, 'utf8')).includes('description: "用于: \\"发版\\""'), 'Skill 说明按 YAML 转义')
    ok(!(await local.createLocalSkill({ scope: 'global', name: 'bad_name' }, agentDir)).ok, '拒绝 pi 不认可的 Skill 名称')
    await writeFile(join(agentDir, 'extensions', 'ignored.mts'), '')
    await mkdir(join(agentDir, 'extensions', 'folder-ext'), { recursive: true })
    await writeFile(join(agentDir, 'extensions', 'folder-ext', 'index.ts'), '')
    const listed = await local.listLocalExtensions('', agentDir)
    ok(!listed.some((e) => e.name === 'ignored.mts') && listed.some((e) => e.name === 'folder-ext' && !e.toggleable), '只列 pi 会加载的扩展，目录型扩展不提供开关')

    // 4. 生效栈聚合检查器
    const snap = await stack.buildEffectiveStackSnapshot({
      agentDir,
      cwd: nested,
      projectTrusted: false,
      skippedExtensions: () => [{ path: 'broken.ts', reason: 'SyntaxError' }]
    })
    ok(
      snap.ok && snap.cwd === nested && snap.projectTrusted === false &&
      snap.instructions.some((i) => i.id === 'project-agents' && i.exists && i.effective) &&
      snap.inheritedInstructions.length > 0 &&
      snap.localExtensions.some((e) => e.name === 'quick-note.ts' && e.enabled) &&
      snap.skippedExtensions.length === 1,
      '页面快照包含指令层、上级指令、本地扩展与启动时跳过的扩展；未受信任时 AGENTS.md 仍生效'
    )

    // 5. P3: 项目级 .pi/settings.json 覆写（保留既有 packages 字段 + 支持源码直写）
    await build({ entryPoints: ['src/main/pi-custom/project-settings.ts'], outfile: 'out/test/pi-custom-proj-settings.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
    await build({ entryPoints: ['src/main/pi-custom/models-json.ts'], outfile: 'out/test/pi-custom-models.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
    await build({ entryPoints: ['src/main/pi-custom/profiles.ts'], outfile: 'out/test/pi-custom-profiles.mjs', bundle: true, platform: 'node', format: 'esm', external: ['proper-lockfile'], logLevel: 'silent' })
    const projSettings = await import(pathToFileURL('out/test/pi-custom-proj-settings.mjs').href)
    const modelsJson = await import(pathToFileURL('out/test/pi-custom-models.mjs').href)
    const profiles = await import(pathToFileURL('out/test/pi-custom-profiles.mjs').href)

    await mkdir(join(projectDir, '.pi'), { recursive: true })
    await writeFile(join(projectDir, '.pi', 'settings.json'), JSON.stringify({ packages: ['npm:demo-pkg'] }, null, 2))
    const psSave = await projSettings.saveProjectPiSettings(projectDir, {
      defaultProvider: 'opencode-go',
      defaultModel: 'deepseek-v4.1-flash',
      defaultThinkingLevel: 'high',
      steeringMode: 'all',
      compactionEnabled: false,
      retryMaxRetries: 5
    })
    ok(psSave.ok, 'saveProjectPiSettings 写入项目级 .pi/settings.json 成功')
    const psRead = await projSettings.readProjectPiSettings(projectDir)
    const psRaw = JSON.parse(await readFile(join(projectDir, '.pi', 'settings.json'), 'utf8'))
    ok(
      psRead.ok &&
      psRead.override.defaultProvider === 'opencode-go' &&
      psRead.override.defaultThinkingLevel === 'high' &&
      psRead.override.compactionEnabled === false &&
      psRead.override.retryMaxRetries === 5 &&
      psRaw.packages?.[0] === 'npm:demo-pkg',
      '项目 .pi/settings.json 完整覆写并无损保留既有 packages 字段'
    )
    const psBadRaw = await projSettings.saveProjectPiSettingsRaw(projectDir, '{ bad json')
    ok(!psBadRaw.ok, 'saveProjectPiSettingsRaw 拦截非法 JSON 防止写坏配置')

    // 6. P3: pi 原生 models.json 高级编辑（headers / compat / 明文密钥掩码与保留）
    const provSave = await modelsJson.savePiCustomProvider({
      id: 'my-gateway',
      baseUrl: 'https://gw.example.com/v1',
      api: 'openai-completions',
      apiKey: 'sk-literal-secret-12345',
      headers: { 'X-Tenant': '${TENANT_ID}' },
      models: [{
        id: 'custom-model',
        reasoning: true,
        contextWindow: 256000,
        maxTokens: 32000,
        compat: { supportsDeveloperRole: false, sendSessionAffinityHeaders: true }
      }]
    }, agentDir)
    ok(provSave.ok, 'savePiCustomProvider 写入自定义 Provider 到 models.json')

    {
      const lost = []
      const projectFile = join(projectDir, '.pi', 'settings.json')
      const modelsFile = join(agentDir, 'models.json')
      const extFile = join(agentDir, 'extensions', 'quick-note.ts')
      const skillFile = join(projectDir, '.pi', 'skills', 'release-check', 'SKILL.md')
      for (const [target, save, retained] of [
        [projectFile, () => projSettings.saveProjectPiSettings(projectDir, { defaultModel: 'demo' }),
          text => JSON.parse(text).packages?.includes('npm:demo-pkg')],
        [modelsFile, () => modelsJson.savePiCustomProvider({
          id: 'other', baseUrl: 'https://example.org/v1', api: 'openai-completions', models: [{ id: 'demo' }]
        }, agentDir), text => JSON.parse(text).providers?.['my-gateway']],
        [extFile, () => local.createLocalExtension({ scope: 'global', name: 'quick-note' }, agentDir)],
        [skillFile, () => local.createLocalSkill({ scope: 'project', cwd: projectDir, name: 'release-check' }, agentDir)]
      ]) {
        const before = await readFile(target, 'utf8')
        const { default: io } = await import('node:fs')
        const { syncBuiltinESMExports } = await import('node:module')
        const original = io.existsSync
        let injected = false
        io.existsSync = (file, ...args) => {
          if (!injected && file === target) {
            injected = true
            return false
          }
          return original(file, ...args)
        }
        syncBuiltinESMExports()
        try {
          await save().catch(() => undefined)
        } finally {
          io.existsSync = original
          syncBuiltinESMExports()
        }
        const after = await readFile(target, 'utf8')
        if (!(retained ? retained(after) : after === before)) lost.push(basename(target))
        if (retained) await writeFile(target, before)
      }
      ok(!lost.length, '文件探测假阴性不能抹去未编辑字段或覆盖现有本地资产', lost.join(', '))
    }

    const mRead = await modelsJson.readPiModelsJson(agentDir)
    const gw = mRead.providers.find((p) => p.id === 'my-gateway')
    ok(
      mRead.ok &&
      gw?.hasLiteralKey === true &&
      gw?.apiKeyRef === undefined &&
      gw?.headers?.['X-Tenant'] === '${TENANT_ID}' &&
      gw?.models[0]?.compat?.supportsDeveloperRole === false,
      'readPiModelsJson 掩码明文密钥、保留动态 headers 与 compat 能力位'
    )

    const provUpd = await modelsJson.savePiCustomProvider({
      id: 'my-gateway',
      baseUrl: 'https://gw2.example.com/v1',
      api: 'openai-completions',
      keepExistingKey: true,
      models: [{ id: 'custom-model' }]
    }, agentDir)
    const rawModels = JSON.parse(await readFile(join(agentDir, 'models.json'), 'utf8'))
    ok(provUpd.ok && rawModels.providers['my-gateway'].apiKey === 'sk-literal-secret-12345', '编辑时 keepExistingKey=true 无损保留原有密钥')

    const provDel = await modelsJson.removePiCustomProvider('my-gateway', agentDir)
    ok(provDel.ok && (await modelsJson.readPiModelsJson(agentDir)).providers.length === 0, 'removePiCustomProvider 成功移除 Provider')

    // 6b. A2 F2: serializeModels 串行、noteModelsWritten、只读恢复拒绝、URL 内嵌凭据拒绝、敏感请求头掩码与保留
    const f2Mod = await importTestBundle({
      stdin: {
        contents: `
          export * from './src/main/pi-custom/models-json.ts'
          export { serializeModels } from './src/main/custom-providers.ts'
          export { watchModelsFile } from './src/main/models-watch.ts'
        `,
        resolveDir: process.cwd(),
        loader: 'ts'
      },
      packages: 'external'
    })

    // 地址内嵌用户名密码拒绝保存
    const credUrlRes = await f2Mod.savePiCustomProvider({
      id: 'cred-gw',
      baseUrl: 'https://alice:topsecret@gw.example.com/v1',
      api: 'openai-completions',
      models: [{ id: 'm1' }]
    }, agentDir)
    ok(!credUrlRes.ok, 'baseUrl 内嵌用户名密码时拒绝保存')

    // 敏感请求头不回传明文，动态引用仍回传，保存时未改动保留原值
    const hdrSave = await f2Mod.savePiCustomProvider({
      id: 'hdr-gw',
      baseUrl: 'https://hdr.example.com/v1',
      api: 'openai-completions',
      headers: {
        Authorization: 'Bearer sk-hdr-secret-999',
        'X-Api-Key': 'raw-key-888',
        'X-Auth-Dynamic': 'Bearer ${MY_TOKEN}',
        'X-Tenant': 'acme'
      },
      models: [{ id: 'm1' }]
    }, agentDir)
    ok(hdrSave.ok, '写入含敏感请求头的 Provider')
    const hdrRead = await f2Mod.readPiModelsJson(agentDir)
    const hdrEntry = hdrRead.providers.find((p) => p.id === 'hdr-gw')
    const serializedRead = JSON.stringify(hdrRead)
    ok(
      !serializedRead.includes('sk-hdr-secret-999') && !serializedRead.includes('raw-key-888'),
      'readPiModelsJson 不向界面回传敏感请求头明文'
    )
    ok(
      hdrEntry?.headers?.['X-Tenant'] === 'acme' &&
      hdrEntry?.headers?.['X-Auth-Dynamic'] === 'Bearer ${MY_TOKEN}' &&
      Array.isArray(hdrEntry?.maskedHeaders) &&
      hdrEntry.maskedHeaders.includes('Authorization') &&
      hdrEntry.maskedHeaders.includes('X-Api-Key'),
      'readPiModelsJson 保留非敏感与动态引用请求头，并标出被掩码的敏感请求头名'
    )
    const hdrKeepSave = await f2Mod.savePiCustomProvider({
      id: 'hdr-gw',
      baseUrl: 'https://hdr.example.com/v2',
      api: 'openai-completions',
      headers: { 'X-Tenant': 'acme-2', 'X-Api-Key': 'new-key-777' },
      keepExistingHeaders: ['Authorization'],
      models: [{ id: 'm1' }]
    }, agentDir)
    const hdrDisk = JSON.parse(await readFile(join(agentDir, 'models.json'), 'utf8')).providers['hdr-gw']
    ok(
      hdrKeepSave.ok &&
      hdrDisk.headers.Authorization === 'Bearer sk-hdr-secret-999' &&
      hdrDisk.headers['X-Api-Key'] === 'new-key-777' &&
      hdrDisk.headers['X-Tenant'] === 'acme-2' &&
      !('X-Auth-Dynamic' in hdrDisk.headers),
      '保存时未改动的敏感请求头保留原值，改动的覆盖，移除的删除'
    )

    // 接入 serializeModels 串行队列
    let releaseLock
    let lockReleased = false
    let saveFinishedBeforeUnlock = false
    const holdLock = f2Mod.serializeModels(async () => {
      await new Promise((resolve) => { releaseLock = resolve })
      lockReleased = true
    })
    await new Promise((r) => setTimeout(r, 10))
    const queuedSave = f2Mod.savePiCustomProvider({
      id: 'lock-gw',
      baseUrl: 'https://lock.example.com/v1',
      api: 'openai-completions',
      models: [{ id: 'm1' }]
    }, agentDir).then((res) => {
      if (!lockReleased) saveFinishedBeforeUnlock = true
      return res
    })
    await new Promise((r) => setTimeout(r, 25))
    releaseLock()
    await holdLock
    const queuedRes = await queuedSave
    ok(queuedRes.ok && !saveFinishedBeforeUnlock, 'savePiCustomProvider 经由 serializeModels 与其他写盘串行排队')

    // 写盘与移除调用 noteModelsWritten，不触发 models-watch 外部变更误报
    let watchTrigger = null
    let externalChanges = 0
    const watcher = f2Mod.watchModelsFile({
      file: join(agentDir, 'models.json'),
      debounceMs: 5,
      watch: (_dir, listener) => {
        watchTrigger = listener
        return { close() {}, on() {} }
      },
      onChange: () => { externalChanges++ }
    })
    try {
      await new Promise((r) => setTimeout(r, 15))
      await f2Mod.savePiCustomProvider({
        id: 'watch-gw',
        baseUrl: 'https://watch.example.com/v1',
        api: 'openai-completions',
        models: [{ id: 'm1' }]
      }, agentDir)
      watchTrigger?.('change', 'models.json')
      await new Promise((r) => setTimeout(r, 30))
      ok(externalChanges === 0, 'savePiCustomProvider 通知 noteModelsWritten，不误报外部变更')

      await f2Mod.removePiCustomProvider('watch-gw', agentDir)
      watchTrigger?.('change', 'models.json')
      await new Promise((r) => setTimeout(r, 30))
      ok(externalChanges === 0, 'removePiCustomProvider 通知 noteModelsWritten，不误报外部变更')
    } finally {
      watcher.close()
    }

    // 只读恢复状态下拒绝写入和删除
    const prevReadonly = process.env.YAN_RESTORED_READONLY
    process.env.YAN_RESTORED_READONLY = '1'
    try {
      const roSave = await f2Mod.savePiCustomProvider({
        id: 'ro-gw',
        baseUrl: 'https://ro.example.com/v1',
        api: 'openai-completions',
        models: [{ id: 'm1' }]
      }, agentDir)
      const roDel = await f2Mod.removePiCustomProvider('hdr-gw', agentDir)
      const afterRo = JSON.parse(await readFile(join(agentDir, 'models.json'), 'utf8')).providers
      ok(!roSave.ok && !roDel.ok && !('ro-gw' in afterRo) && 'hdr-gw' in afterRo, '只读恢复状态下拒绝保存与移除自定义 Provider')
    } finally {
      if (prevReadonly === undefined) delete process.env.YAN_RESTORED_READONLY
      else process.env.YAN_RESTORED_READONLY = prevReadonly
    }
    await f2Mod.removePiCustomProvider('hdr-gw', agentDir)
    await f2Mod.removePiCustomProvider('lock-gw', agentDir)

    // 7. P3: 身份与工作流预设（保存 / 列表 / 套用落盘为标准 pi 原生文件 / 删除）
    const pSave = await profiles.savePiProfile({
      id: 'user:sec-audit',
      name: '安全审计',
      description: '专注漏洞审计与权限边界检查',
      defaultThinkingLevel: 'high',
      appendSystem: '## 安全审计\n- 重点核查路径遍历、命令注入与凭据隔离。'
    }, dataDir)
    ok(pSave.ok, 'savePiProfile 保存自定义身份预设')
    const dirs = { agentDir, dataDir }
    const pList = await profiles.listPiProfiles('', dirs)
    ok(pList.profiles.length >= 4 && pList.profiles.some((p) => p.id === 'user:sec-audit') && !pList.active.global, 'listPiProfiles 合并内置预设与用户自定义预设')
    ok(!(await profiles.savePiProfile({ id: '', name: '空预设', description: '' }, dataDir)).ok, '拒绝什么都不改的预设')

    const appendFile = join(projectDir, '.pi', 'APPEND_SYSTEM.md')
    const settingsFile = join(projectDir, '.pi', 'settings.json')
    const own = '# 我自己的约定\r\n- 保留\r\n'
    const settingsBefore = { packages: ['npm:demo-pkg'], defaultModel: 'mine', defaultThinkingLevel: 'low', steeringMode: 'all', retry: { maxRetries: 5 } }
    const reset = async () => {
      await writeFile(appendFile, own)
      await writeFile(settingsFile, JSON.stringify(settingsBefore))
    }
    const readSettings = async () => JSON.parse(await readFile(settingsFile, 'utf8'))
    const active = async (cwd = projectDir) => (await profiles.listPiProfiles(cwd, dirs)).active
    await reset()
    const pApply = await profiles.applyPiProfile('user:sec-audit', 'project', projectDir, dirs)
    const applied = await readFile(appendFile, 'utf8')
    ok(pApply.ok && applied.startsWith('# 我自己的约定') && applied.includes('## 安全审计'), '套用预设接在已有内容之后，不覆盖')
    assertEqual(ok, await readSettings(), { ...settingsBefore, defaultThinkingLevel: 'high' }, '只改预设自己的键，其他设置不动')
    ok((await active()).project?.id === 'user:sec-audit' && !(await active()).global, '列表标出正在使用的预设')

    await profiles.applyPiProfile('builtin:writing', 'project', projectDir, dirs)
    const switched = await readFile(appendFile, 'utf8')
    ok(!switched.includes('安全审计') && switched.startsWith('# 我自己的约定') && (await readSettings()).defaultThinkingLevel === 'medium', '换预设时先移除上一个，不会叠加')
    ok((await profiles.cancelPiProfile('project', projectDir, dirs)).ok && await readFile(appendFile, 'utf8') === own, '取消后 APPEND_SYSTEM.md 逐字恢复')
    assertEqual(ok, await readSettings(), settingsBefore, '取消后设置恢复')
    ok(!(await active()).project && !(await profiles.cancelPiProfile('project', projectDir, dirs)).ok, '取消后不再标为使用中，重复取消给出错误')

    const { spawnSync } = await import('node:child_process')
    const switchChild = async () => {
      const [moduleUrl, folder, dataDir, agentDir, mode] = process.argv.slice(1)
      const { join } = await import('node:path')
      const fs = (await import('node:fs/promises')).default
      const { writeFileSync } = await import('node:fs')
      const rename = fs.rename
      fs.rename = async (from, to) => {
        if (to === join(folder, '.pi', 'settings.json')) {
          writeFileSync(join(folder, 'interrupted'), mode)
          if (mode === 'exit') process.kill(process.pid, 'SIGKILL')
          throw Object.assign(new Error('fixture: cannot replace settings'), { code: 'EACCES' })
        }
        return rename(from, to)
      }
      ;(await import('node:module')).syncBuiltinESMExports()
      const api = await import(moduleUrl)
      const result = await api.applyPiProfile('user:sec-audit', 'project', folder, { dataDir, agentDir })
      if (result.ok) throw new Error('Unexpected switch success')
    }
    const custom = { id: 'user:append', name: '原预设', description: '', appendSystem: '保留我的原预设' }
    ok((await profiles.savePiProfile(custom, dataDir)).ok, '准备纯追加预设')
    const moduleUrl = pathToFileURL('out/test/pi-custom-profiles.mjs').href
    const differences = []
    for (const mode of ['error', 'exit']) {
      const folder = join(dir, 'switch-' + mode)
      const target = join(folder, '.pi')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'APPEND_SYSTEM.md'), own)
      await writeFile(join(target, 'settings.json'), JSON.stringify(settingsBefore))
      ok((await profiles.applyPiProfile(custom.id, 'project', folder, dirs)).ok, 'A 已生效')
      const snapshot = async api => ({
        active: (await api.listPiProfiles(folder, dirs)).active.project?.id ?? null,
        append: await readFile(join(target, 'APPEND_SYSTEM.md'), 'utf8').catch(() => null),
        settings: JSON.parse(await readFile(join(target, 'settings.json'), 'utf8').catch(() => 'null'))
      })
      const before = await snapshot(profiles)
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', '(' + switchChild + ')()', moduleUrl, folder, dataDir, agentDir, mode],
        { windowsHide: true, timeout: 15000, encoding: 'utf8' })
      ok(!child.error && existsSync(join(folder, 'interrupted')) && (mode === 'exit' ? child.status !== 0 : child.status === 0),
        '切换 B 到达设置替换点：' + mode, String(child.error ?? child.stderr))
      const after = await snapshot(await import(moduleUrl + '?reopen=' + mode))
      if (JSON.stringify(before) !== JSON.stringify(after)) differences.push({ mode, before, after })
    }
    ok(!differences.length, '预设替换被打断后应恢复原预设、指令和设置', JSON.stringify(differences))

    await profiles.applyPiProfile('user:sec-audit', 'project', projectDir, dirs)
    await writeFile(appendFile, `${await readFile(appendFile, 'utf8')}\n- 套用后新加的\n`)
    await writeFile(settingsFile, JSON.stringify({ ...await readSettings(), defaultThinkingLevel: 'max' }))
    await profiles.cancelPiProfile('project', projectDir, dirs)
    const kept = await readFile(appendFile, 'utf8')
    ok(kept.includes('- 保留') && kept.includes('套用后新加的') && !kept.includes('安全审计') && (await readSettings()).defaultThinkingLevel === 'max', '套用后用户自己改的内容与设置在取消时保留')

    const brief = { id: 'user:brief', name: '简洁', description: '', appendSystem: '简洁' }
    ok((await profiles.savePiProfile(brief, dataDir)).ok, '已保存简短预设')
    const originalSentence = '要求：简洁\r\n'
    await writeFile(appendFile, originalSentence)
    ok((await profiles.applyPiProfile(brief.id, 'project', projectDir, dirs)).ok, '已追加同文预设')
    await writeFile(appendFile, originalSentence)
    await profiles.cancelPiProfile('project', projectDir, dirs)
    const remaining = await readFile(appendFile, 'utf8').catch(() => null)
    ok(remaining === originalSentence, '手动删掉追加段后再取消不应截掉原句', JSON.stringify({ originalSentence, remaining }))

    const fresh = join(dir, 'fresh')
    await mkdir(fresh)
    await profiles.applyPiProfile('builtin:deep-dev', 'project', fresh, dirs)
    ok(existsSync(join(fresh, '.pi', 'APPEND_SYSTEM.md')) && existsSync(join(fresh, '.pi', 'settings.json')), '空项目套用后写出两个文件')
    await profiles.cancelPiProfile('project', fresh, dirs)
    ok((await readdir(fresh)).length === 0, '取消后不留下空文件或空目录')

    const lockfile = (await import('proper-lockfile')).default
    const lock = lockfile.lock
    const rival = async (file, value) => {
      const release = await lock(file, { realpath: false })
      try { await writeFile(file, JSON.stringify(value)) } finally { await release() }
    }
    await reset()
    const emptyProject = join(dir, 'competing')
    const emptySettings = join(emptyProject, '.pi', 'settings.json')
    await mkdir(emptyProject)
    let entered = false, exited = false
    try {
      // 竞争写者先拿到文件锁、提交并释放，预设随后获得锁。
      lockfile.lock = async (file, options) => {
        if (file === settingsFile && !entered) {
          entered = true
          await rival(file, { ...settingsBefore, defaultThinkingLevel: 'medium' })
        }
        return lock(file, options)
      }
      ok((await profiles.applyPiProfile('user:sec-audit', 'project', projectDir, dirs)).ok && entered &&
        (await readSettings()).defaultThinkingLevel === 'high', '竞争写者完成后成功套用预设')
      ok((await profiles.cancelPiProfile('project', projectDir, dirs)).ok, '取消有原始设置的预设')
      ok((await profiles.applyPiProfile('user:sec-audit', 'project', emptyProject, dirs)).ok, '空项目已套用预设')
      // 第二名写者在取消操作交还锁之后合法写入。
      lockfile.lock = async (file, options) => {
        const release = await lock(file, options)
        return async () => {
          await release()
          if (file === emptySettings && !exited) {
            exited = true
            await rival(file, { defaultModel: 'new-model' })
          }
        }
      }
      ok((await profiles.cancelPiProfile('project', emptyProject, dirs)).ok && exited, '取消释放文件锁后提交新设置')
    } finally { lockfile.lock = lock }
    const level = (await readSettings()).defaultThinkingLevel
    const saved = JSON.parse(await readFile(emptySettings, 'utf8').catch(() => 'null'))
    ok(level === 'medium' && saved?.defaultModel === 'new-model', '取消要恢复最后一次合法基线，并保留解锁后的新设置', JSON.stringify({ level, saved }))

    await writeFile(join(agentDir, 'settings.json'), '{ broken')
    const globalAppend = await readFile(join(agentDir, 'APPEND_SYSTEM.md'), 'utf8')
    const refused = await profiles.applyPiProfile('builtin:deep-dev', 'global', '', dirs)
    ok(!refused.ok && await readFile(join(agentDir, 'settings.json'), 'utf8') === '{ broken' && await readFile(join(agentDir, 'APPEND_SYSTEM.md'), 'utf8') === globalAppend && !(await active()).global, '全局 settings.json 损坏时拒绝套用，两个文件都不动')

    await reset()
    const appendOnly = { id: 'user:append-only', name: '补充', description: '', appendSystem: '只补充指令' }
    ok((await profiles.savePiProfile(appendOnly, dataDir)).ok, '保存纯追加预设')
    ok((await profiles.applyPiProfile(appendOnly.id, 'project', projectDir, dirs)).ok, '先启用纯追加预设')
    ok((await profiles.applyPiProfile('user:sec-audit', 'project', projectDir, dirs)).ok, '成功切换至同时更改设置的预设')
    ok((await active()).project?.id === 'user:sec-audit' && !(await readFile(appendFile, 'utf8')).includes(appendOnly.appendSystem),
      '只保留新预设的激活状态和追加内容')
    await profiles.cancelPiProfile('project', projectDir, dirs)
    ok(await readFile(appendFile, 'utf8') === own && !(await active()).project, '取消切换后的预设不复活前一个预设')
    assertEqual(ok, await readSettings(), settingsBefore, '取消后回到最初设置')

    const concise = { id: 'user:concise', name: '精简', description: '', appendSystem: '简洁' }
    const original = '要求：简洁\r\n'
    await writeFile(appendFile, original)
    ok((await profiles.savePiProfile(concise, dataDir)).ok, '保存与原句部分重合的预设')
    await profiles.applyPiProfile(concise.id, 'project', projectDir, dirs)
    ok((await readFile(appendFile, 'utf8')).split('简洁').length === 3, '原句与追加段同时存在')
    await profiles.cancelPiProfile('project', projectDir, dirs)
    ok(await readFile(appendFile, 'utf8') === original, '未手工编辑时精确移除追加段，保留同文原句和换行')

    await reset()
    const latest = { ...settingsBefore, defaultThinkingLevel: 'medium' }
    await writeFile(settingsFile, JSON.stringify(latest))
    await profiles.applyPiProfile('user:sec-audit', 'project', projectDir, dirs)
    const updated = { ...await readSettings(), defaultModel: 'updated-during-use' }
    await writeFile(settingsFile, JSON.stringify(updated))
    await profiles.cancelPiProfile('project', projectDir, dirs)
    assertEqual(ok, await readSettings(), { ...latest, defaultModel: 'updated-during-use' },
      '取消恢复套用前最近的思考等级，不回滚使用期间更新的模型')

    ok((await profiles.deletePiProfile('user:sec-audit', dataDir)).ok, 'deletePiProfile 删除自定义预设')
  })
})

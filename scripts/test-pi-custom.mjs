import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { build } from 'esbuild'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  await build({ entryPoints: ['src/main/pi-custom/instructions.ts'], outfile: 'out/test/pi-custom-instructions.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  await build({ entryPoints: ['src/main/pi-custom/package-components.ts'], outfile: 'out/test/pi-custom-pkg-comp.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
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

    const layers = await instr.listInstructionLayers(projectDir, agentDir)
    ok(
      layers.some((l) => l.id === 'global-append' && l.exists) &&
      layers.some((l) => l.id === 'project-system' && l.exists && l.overridesBase === true),
      'listInstructionLayers 准确报告各层存在状态与 SYSTEM 覆写标记'
    )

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

    // 4. 生效栈聚合检查器
    const snap = await stack.buildEffectiveStackSnapshot({
      agentDir,
      dataDir,
      cwd: projectDir,
      projectTrusted: true,
      mcpSnapshot: async () => ({
        context: 'c', revision: 'r', project: { id: 'p', name: 'proj', cwd: projectDir }, projectTrusted: true,
        global: [],
        projectServices: [
          { key: 'native:global:deepwiki', name: 'deepwiki', title: 'deepwiki', backend: 'native', owner: 'pi', scope: 'global', enabled: true, inherited: true, overridden: false, transport: 'http', source: '', connection: 'https://mcp.deepwiki.com', exposure: 'codemode', toolExposureCount: 1 }
        ],
        errors: [], busy: false, nativeConfigChanged: false
      }),
      skippedExtensions: () => [{ path: 'broken.ts', reason: 'SyntaxError' }],
      sessionSkillCount: async () => 1
    })
    ok(
      snap.ok &&
      snap.instructions.some((i) => i.id === 'global-append' && i.exists) &&
      snap.localExtensions.some((e) => e.name === 'quick-note.ts' && e.enabled) &&
      snap.packages.some((p) => p.name === 'pi-sample-kit') &&
      snap.mcps.some((m) => m.name === 'deepwiki' && m.toolExposureCount === 1) &&
      snap.skillCounts.project === 1 &&
      snap.skillCounts.session === 1 &&
      snap.skippedExtensions.length === 1 &&
      snap.nativeFiles.some((f) => f.id === 'global-settings' && f.exists),
      'EffectiveStackSnapshot 完整聚合指令层、本地扩展、pi 包、MCP 策略、Skill 计数、跳过故障诊断与原生文件清单'
    )

    // 5. P3: 项目级 .pi/settings.json 覆写（保留既有 packages 字段 + 支持源码直写）
    await build({ entryPoints: ['src/main/pi-custom/project-settings.ts'], outfile: 'out/test/pi-custom-proj-settings.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
    await build({ entryPoints: ['src/main/pi-custom/models-json.ts'], outfile: 'out/test/pi-custom-models.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
    await build({ entryPoints: ['src/main/pi-custom/profiles.ts'], outfile: 'out/test/pi-custom-profiles.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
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

    // 7. P3: 身份与工作流预设（保存 / 列表 / 套用落盘为标准 pi 原生文件 / 删除）
    const pSave = await profiles.savePiProfile({
      id: 'user:sec-audit',
      name: '安全审计',
      description: '专注漏洞审计与权限边界检查',
      defaultThinkingLevel: 'high',
      appendSystem: '## 安全审计\n- 重点核查路径遍历、命令注入与凭据隔离。'
    }, dataDir)
    ok(pSave.ok, 'savePiProfile 保存自定义身份预设')
    const pList = await profiles.listPiProfiles(dataDir)
    ok(pList.profiles.length >= 4 && pList.profiles.some((p) => p.id === 'user:sec-audit'), 'listPiProfiles 合并内置预设与用户自定义预设')

    const pApply = await profiles.applyPiProfile('user:sec-audit', 'project', projectDir, { agentDir, dataDir })
    const appliedAppend = await readFile(join(projectDir, '.pi', 'APPEND_SYSTEM.md'), 'utf8')
    const appliedProjSettings = JSON.parse(await readFile(join(projectDir, '.pi', 'settings.json'), 'utf8'))
    ok(
      pApply.ok &&
      appliedAppend.includes('安全审计') &&
      appliedProjSettings.defaultThinkingLevel === 'high',
      'applyPiProfile 将预设直接落盘为标准 pi 原生 .pi/APPEND_SYSTEM.md 与 .pi/settings.json'
    )
    const pDel = await profiles.deletePiProfile('user:sec-audit', dataDir)
    ok(pDel.ok, 'deletePiProfile 删除自定义预设')
  })
})

import './lib/test-isolate.mjs'
import { existsSync } from 'node:fs'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const saved = {
    APPDATA: process.env.APPDATA,
    YAN_PI_DIR: process.env.YAN_PI_DIR,
    YAN_DATA_DIR: process.env.YAN_DATA_DIR,
    YAN_SESSIONS_DIR: process.env.YAN_SESSIONS_DIR,
    PORTABLE_EXECUTABLE_DIR: process.env.PORTABLE_EXECUTABLE_DIR
  }
  const restoreEnv = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }

  try {
    await withTestDir('inkstone-legacy-migration-', async (root) => {
      const rebase = await compile('src/main/data-rebase.ts')
      const skipShared = await compile('src/shared/pi-extension-skip.ts', { platform: 'neutral' })
      const proto = await compile('src/main/protocol.ts')

      // 1. data-rebase: handles plain paths + Windows case-insensitive file:/// URLs + cleanMachinePaths
      const oldYan = 'C:\\Users\\Alice\\.pi\\agent\\yan'
      const oldPi = 'C:\\Users\\Alice\\.pi\\agent'
      const oldSessions = 'C:\\Users\\Alice\\.pi\\agent\\sessions'
      const newRoot = join(root, 'rebased')
      const newYan = join(newRoot, 'yan')
      const newPi = join(newRoot, 'pi-agent')
      const newSessions = join(newPi, 'sessions')
      await mkdir(join(newSessions, '--proj--'), { recursive: true })
      await mkdir(newYan, { recursive: true })
      await writeFile(
        join(newYan, 'desktop.json'),
        JSON.stringify({
          cwd: 'D:\\OldMachine\\Repo',
          projects: [{ id: 'p1', cwd: 'D:\\OldMachine\\Repo' }],
          guardAllowRoots: ['D:\\OldMachine\\Allowed'],
          piBin: 'D:\\OldMachine\\pi.js',
          attachment: 'file:///c:/users/alice/.pi/agent/yan/attachments/a.png'
        }),
        'utf8'
      )
      await writeFile(
        join(newYan, 'session-chains.json'),
        JSON.stringify({
          version: 1,
          chains: [
            {
              chainId: `${oldSessions}/--proj--/s1.jsonl`,
              segments: [{ sessionFile: `${oldSessions}/--proj--/s1.jsonl`, startedAt: 1, handoffId: null }],
              updatedAt: 1
            }
          ],
          updatedAt: 1
        }),
        'utf8'
      )
      await writeFile(
        join(newSessions, '--proj--', 's1.jsonl'),
        `${JSON.stringify({ type: 'message', file: 'file:///C:/Users/ALICE/.pi/agent/yan/attachments/img.png' })}\n`,
        'utf8'
      )

      const res = await rebase.rebaseDataRoot({
        oldRoots: { sessions: [oldSessions], yan: [oldYan], piAgent: [oldPi] },
        newRoots: { sessions: newSessions, yan: newYan, piAgent: newPi },
        cleanMachinePaths: true
      })
      ok(res.updatedFiles >= 3, 'data-rebase 重写 desktop、session-chains 与 sessions', String(res.updatedFiles))
      const nextDesktop = JSON.parse(await readFile(join(newYan, 'desktop.json'), 'utf8'))
      ok(nextDesktop.cwd === newYan && nextDesktop.projects.length === 0 && nextDesktop.guardAllowRoots.length === 0 && !nextDesktop.piBin, '换机清洗清除了旧机专属路径')
      ok(nextDesktop.attachment.toLowerCase().includes('/rebased/yan/attachments/a.png'), 'file:/// URL 按大小写不敏感正确重写', nextDesktop.attachment)
      const nextSession = JSON.parse((await readFile(join(newSessions, '--proj--', 's1.jsonl'), 'utf8')).trim())
      ok(nextSession.file.toLowerCase().includes('/rebased/yan/attachments/img.png'), '会话 jsonl 中的大写用户名 file:/// URL 也被正确重写', nextSession.file)

      // 2. parsePiBuiltinNames accepts new future builtin extension names without degrading
      const parsedBuiltins = skipShared.parsePiBuiltinNames('const builtInExtensions=[{name:"mcp",factory:a},{name:"codemode",factory:b},{name:"future-tool",factory:c}];')
      ok(Array.isArray(parsedBuiltins) && parsedBuiltins.includes('future-tool'), '未来 pi 新增内置扩展名时不再退化返回 null')

      // 3. bundledOnly mode refuses global pi fallback when bundled missing
      const noBundle = proto.resolvePi({ override: join(root, 'missing-pi.js'), bundledOnly: true })
      ok(noBundle.source === 'bundled', 'bundledOnly 保持内置来源而不回退到 global/path/shell', JSON.stringify(noBundle))

      // 4. Legacy migration: default directory & relocated Junction stay on target drive
      const home = join(root, 'home')
      const legacy = join(home, '.pi', 'agent')
      const movedTarget = join(root, 'drive-d', 'MyOldData')
      await mkdir(join(movedTarget, 'yan', 'attachments'), { recursive: true })
      await mkdir(join(movedTarget, 'sessions', '--p--'), { recursive: true })
      await writeFile(join(movedTarget, 'settings.json'), JSON.stringify({ retry: { maxRetries: 5 } }), 'utf8')
      await writeFile(join(movedTarget, 'yan', 'desktop.json'), JSON.stringify({ cwd: movedTarget, lang: 'zh-CN' }), 'utf8')
      await writeFile(join(movedTarget, 'sessions', '--p--', '1.jsonl'), '{"type":"session","id":"s1"}\n', 'utf8')
      await mkdir(join(home, '.pi'), { recursive: true })
      await symlink(movedTarget, legacy, 'junction')

      delete process.env.YAN_PI_DIR
      delete process.env.YAN_DATA_DIR
      delete process.env.YAN_SESSIONS_DIR
      delete process.env.PORTABLE_EXECUTABLE_DIR
      process.env.APPDATA = join(root, 'appdata')

      const pathsMod = await compile('src/main/paths.ts')
      const plan = pathsMod.resolveLegacyMigrationTarget(legacy, join(home, '.inkstone'))
      ok(plan?.mode === 'relocated', '检测到旧 ~/.pi/agent 是 Junction，识别为 relocated 模式', JSON.stringify(plan))
      ok(plan?.targetRoot === join(root, 'drive-d', 'MyOldData-inkstone'), '目标根目录落在原迁移盘同级目录，不回拷 C 盘', plan?.targetRoot)

      const migMod = await compile('src/main/legacy-pi-migration.ts')
      const migResult = await migMod.runLegacyPiMigration(plan)
      ok(migResult.ok === true, '老用户已迁移目录全量带到新独立目录成功', migResult.error)
      ok(existsSync(join(plan.targetRoot, 'pi-agent', 'settings.json')), 'pi-agent/settings.json 完整带入')
      ok(existsSync(join(plan.targetRoot, 'pi-agent', 'sessions', '--p--', '1.jsonl')), '会话记录完整带入')
      ok(existsSync(join(plan.targetRoot, 'yan', 'desktop.json')), 'yan/desktop.json 完整带入')
      ok(existsSync(join(movedTarget, 'yan', 'desktop.json')), '原目录数据完整保留，未破坏外部 pi')
      ok(pathsMod.readDataRootPointer() === plan.targetRoot, '已写入 data-root.json 指向同盘新独立目录', pathsMod.readDataRootPointer())

      // 5. 用户选「迁移」：同盘直接改名，原位置不再留 pi 数据，白名单外的文件不动
      const home2 = join(root, 'home2')
      const legacy2 = join(home2, '.pi', 'agent')
      await mkdir(join(legacy2, 'yan'), { recursive: true })
      await mkdir(join(legacy2, 'sessions', '--p--'), { recursive: true })
      await mkdir(join(legacy2, 'third-party'), { recursive: true })
      await writeFile(join(legacy2, 'settings.json'), '{}', 'utf8')
      await writeFile(join(legacy2, 'yan', 'desktop.json'), JSON.stringify({ lang: 'zh-CN' }), 'utf8')
      await writeFile(join(legacy2, 'sessions', '--p--', '1.jsonl'), '{"type":"session","id":"s2"}\n', 'utf8')
      await writeFile(join(legacy2, 'third-party', 'keep.txt'), 'x', 'utf8')
      const plan2 = pathsMod.resolveLegacyMigrationTarget(legacy2, join(home2, '.inkstone'))
      ok(plan2?.mode === 'default', '普通目录识别为 default 模式', JSON.stringify(plan2))
      const estimate = await migMod.estimateLegacyPiMigration(plan2)
      ok(estimate.sameVolume && estimate.piFiles === 2 && estimate.yanFiles === 1 && estimate.copyExtraBytes > 0, '预估给出 pi 与砚数据大小及复制多占的空间', JSON.stringify(estimate))
      const moved = await migMod.runLegacyPiMigration(plan2, undefined, 'move')
      ok(moved.ok === true && moved.choice === 'move', '选「迁移」时迁移成功', moved.error)
      const to2 = plan2.targetRoot
      ok(existsSync(join(to2, 'pi-agent', 'settings.json')) && existsSync(join(to2, 'pi-agent', 'sessions', '--p--', '1.jsonl')) && existsSync(join(to2, 'yan', 'desktop.json')), '迁移后数据都在新位置')
      ok(!existsSync(join(legacy2, 'settings.json')) && !existsSync(join(legacy2, 'sessions')) && !existsSync(join(legacy2, 'yan')), '迁移后原位置不再保留一份，不多占空间')
      ok(existsSync(join(legacy2, 'third-party', 'keep.txt')), '白名单外的第三方文件留在原处')
      const marker = JSON.parse(await readFile(join(to2, '.inkstone-migrated.json'), 'utf8'))
      ok(marker.choice === 'move', '迁移标记记下用户的选择', JSON.stringify(marker))
    })
  } finally {
    restoreEnv()
  }
})

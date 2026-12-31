import './lib/test-isolate.mjs'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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

      // 6. 迁移失败：旧数据不动、结果标明旧位置完整，全局日志记下失败步骤与错误码
      const home3 = join(root, 'home3')
      const legacy3 = join(home3, '.pi', 'agent')
      await mkdir(join(legacy3, 'yan'), { recursive: true })
      await mkdir(join(legacy3, 'sessions', '--p--'), { recursive: true })
      await writeFile(join(legacy3, 'settings.json'), '{}', 'utf8')
      await writeFile(join(legacy3, 'sessions', '--p--', 'a.jsonl'), '{}\n', 'utf8')
      await writeFile(join(legacy3, 'yan', 'desktop.json'), '{}', 'utf8')
      const plan3 = pathsMod.resolveLegacyMigrationTarget(legacy3, join(home3, '.inkstone'))
      await mkdir(home3, { recursive: true })
      await writeFile(plan3.targetRoot, 'not a folder', 'utf8')
      const failed = await migMod.runLegacyPiMigration(plan3, undefined, 'move')
      ok(failed.ok === false && failed.legacyIntact === true, '新位置不可写时迁移失败，并标明旧位置完整', JSON.stringify(failed))
      ok(existsSync(join(legacy3, 'sessions', '--p--', 'a.jsonl')) && existsSync(join(legacy3, 'yan', 'desktop.json')) && existsSync(join(legacy3, 'settings.json')), '失败后旧位置的会话、设置和 yan 都还在')
      ok(!existsSync(join(legacy3, 'yan', '.runtime-writer')), '失败后释放旧 yan 的写入锁')
      const appLog = await compile('src/main/app-log.ts')
      const logText = await readFile(appLog.appLogFile(), 'utf8')
      ok(appLog.appLogDir() === join(root, 'appdata', 'yan-desktop', 'logs'), '安装版日志在控制目录，不在迁移源或目标的 yan 里', appLog.appLogDir())
      ok(logText.includes(`legacy start mode=default choice=move from=${legacy3}`) && /ERROR \[migration\] legacy failed step=prepare-target\n.*code=E[A-Z]+/.test(logText) && logText.includes('legacyIntact=true'), '日志记下迁移方案、失败步骤、错误码与失败后状态', logText)

      {
        const from = join(root, 'unreadable-target-source')
        const to = join(root, 'unreadable-target')
        const dest = join(to, 'pi-agent')
        await mkdir(join(from, 'yan'), { recursive: true })
        await mkdir(dest, { recursive: true })
        await writeFile(join(from, 'yan', 'desktop.json'), '{}')
        await writeFile(join(from, 'AGENTS.md'), 'incoming')
        await writeFile(join(dest, 'AGENTS.md'), 'keep-me')
        let result
        const { default: io } = await import('node:fs')
        const { syncBuiltinESMExports } = await import('node:module')
        const original = io.readdirSync
        let injected = false
        io.readdirSync = (file, ...args) => {
          if (!injected && file === dest) {
            injected = true
            throw Object.assign(new Error('synthetic EIO'), { code: 'EIO' })
          }
          return original(file, ...args)
        }
        syncBuiltinESMExports()
        try {
          const migration = await compile('src/main/legacy-pi-migration.ts')
          result = await migration.runLegacyPiMigration(pathsMod.resolveLegacyMigrationTarget(from, to))
        } finally {
          io.readdirSync = original
          syncBuiltinESMExports()
        }
        const retained = result.asideDir ? join(result.asideDir, 'pi-agent') : dest
        ok(await readFile(join(retained, 'AGENTS.md'), 'utf8') === 'keep-me', '目标目录列举失败不能跳过原有指令备份', JSON.stringify({ injected, migrated: result.ok, aside: !!result.asideDir }))
      }

      // 7. 已受影响的用户：上次失败后新位置被当成空目录打开过（有 desktop.json 和新会话），重试时旧数据优先、新会话并回、原有内容挪开不删
      const home4 = join(root, 'home4')
      const legacy4 = join(home4, '.pi', 'agent')
      const to4 = join(home4, '.inkstone')
      await mkdir(join(legacy4, 'yan'), { recursive: true })
      await mkdir(join(legacy4, 'sessions', '--p--'), { recursive: true })
      await writeFile(join(legacy4, 'yan', 'desktop.json'), JSON.stringify({ lang: 'zh-CN', real: true }), 'utf8')
      await writeFile(join(legacy4, 'sessions', '--p--', 'old.jsonl'), '{"type":"session","id":"old"}\n', 'utf8')
      await writeFile(join(legacy4, 'auth.json'), '{"legacy":true}', 'utf8')
      await mkdir(join(to4, 'yan'), { recursive: true })
      await mkdir(join(to4, 'pi-agent', 'sessions', '--p--'), { recursive: true })
      await writeFile(join(to4, 'yan', 'desktop.json'), JSON.stringify({ empty: true }), 'utf8')
      const oldAttachments = join(legacy4, 'yan', 'attachments')
      const newAttachments = join(to4, 'yan', 'attachments')
      await mkdir(oldAttachments, { recursive: true })
      await mkdir(newAttachments, { recursive: true })
      await writeFile(join(oldAttachments, 'same.png'), 'legacy-wins')
      await writeFile(join(newAttachments, 'same.png'), 'keep-in-backup')
      await writeFile(join(newAttachments, 'new.png'), 'new-image')
      const newSession = join(to4, 'pi-agent', 'sessions', '--p--', 'new.jsonl')
      const newImageUrl = pathToFileURL(join(newAttachments, 'new.png')).href
      await writeFile(newSession, JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'image', url: newImageUrl }] } }) + '\n', 'utf8')
      await writeFile(join(to4, 'pi-agent', 'models.json'), '{"fromNew":true}', 'utf8')
      const plan4 = pathsMod.resolveLegacyMigrationTarget(legacy4, to4)
      const healed = await migMod.runLegacyPiMigration(plan4, undefined, 'move')
      ok(healed.ok === true && !!healed.asideDir, '新位置已有数据时仍能迁移，原有内容挪到一旁', JSON.stringify(healed))
      ok(JSON.parse(await readFile(join(to4, 'yan', 'desktop.json'), 'utf8')).real === true, '旧 desktop.json 生效，不被空目录生成的那份覆盖')
      ok(existsSync(join(to4, 'pi-agent', 'sessions', '--p--', 'old.jsonl')) && existsSync(newSession), '旧会话迁入，空目录期间新建的会话也并回')
      ok((await readFile(newSession, 'utf8')).includes(newImageUrl) && await readFile(join(newAttachments, 'new.png'), 'utf8') === 'new-image', '并回来的会话仍能按原地址读取附件')
      ok(await readFile(join(newAttachments, 'same.png'), 'utf8') === 'legacy-wins' && await readFile(join(healed.asideDir, 'yan', 'attachments', 'same.png'), 'utf8') === 'keep-in-backup', '同名附件不覆盖，另一份仍留在迁移备份内')
      ok(await readFile(join(to4, 'pi-agent', 'auth.json'), 'utf8') === '{"legacy":true}' && await readFile(join(to4, 'pi-agent', 'models.json'), 'utf8') === '{"fromNew":true}', '旧位置有的文件用旧的，只有新位置才有的文件补回')
      ok(JSON.parse(await readFile(join(healed.asideDir, 'yan', 'desktop.json'), 'utf8')).empty === true, '被替换的 desktop.json 留在备份目录，没有删除')
      ok(existsSync(join(to4, '.inkstone-migrated.json')) && !existsSync(join(to4, '.inkstone-migrating.json')), '完成后写迁移标记并清掉进行中记录')

      // 8. 会话目录是联接：按内容复制过去，联接指向的原目录不动
      const home5 = join(root, 'home5')
      const legacy5 = join(home5, '.pi', 'agent')
      const realSessions = join(root, 'drive-e', 'sessions')
      await mkdir(join(realSessions, '--p--'), { recursive: true })
      await writeFile(join(realSessions, '--p--', 'linked.jsonl'), '{"type":"session","id":"linked"}\n', 'utf8')
      await mkdir(join(legacy5, 'yan'), { recursive: true })
      await writeFile(join(legacy5, 'yan', 'desktop.json'), '{}', 'utf8')
      await symlink(realSessions, join(legacy5, 'sessions'), 'junction')
      const plan5 = pathsMod.resolveLegacyMigrationTarget(legacy5, join(home5, '.inkstone'))
      const linked = await migMod.runLegacyPiMigration(plan5, undefined, 'move')
      ok(linked.ok === true && existsSync(join(plan5.targetRoot, 'pi-agent', 'sessions', '--p--', 'linked.jsonl')), '联接的会话目录按内容迁入，不再被跳过', JSON.stringify(linked))
      ok(existsSync(join(realSessions, '--p--', 'linked.jsonl')), '联接指向的原目录不删')

      const home6 = join(root, 'home6')
      const legacy6 = join(home6, '.pi', 'agent')
      const target6 = join(home6, '.inkstone')
      const journal6 = join(target6, pathsMod.LEGACY_MIGRATION_PROGRESS)
      const marker6 = join(target6, pathsMod.LEGACY_MIGRATION_MARKER)
      await mkdir(join(legacy6, 'yan'), { recursive: true })
      await mkdir(join(legacy6, 'sessions'), { recursive: true })
      await writeFile(join(legacy6, 'yan', 'desktop.json'), '{}')
      await writeFile(join(legacy6, 'sessions', 'keep.jsonl'), '{}\n')
      const plan6 = pathsMod.resolveLegacyMigrationTarget(legacy6, target6)
      const committed = await migMod.runLegacyPiMigration(plan6, ({ phase }) => {
        if (phase === 'cleanup') {
          rmSync(journal6)
          mkdirSync(journal6)
        }
      }, 'move')
      ok(committed.ok && migMod.legacyMigrationDone([target6]) && existsSync(journal6), '清理进行中记录失败时，仍承认已提交的迁移', JSON.stringify(committed))
      ok(existsSync(join(target6, 'pi-agent', 'sessions', 'keep.jsonl')) && !existsSync(join(legacy6, 'sessions')), '提交后清理失败不会把会话移回旧位置')
      await writeFile(marker6, JSON.stringify({ version: 1 }))
      ok(!migMod.legacyMigrationDone([target6]), '旧格式标记和进行中记录并存时，不误判为已完成')

      const home7 = join(root, 'home7')
      const legacy7 = join(home7, '.pi', 'agent')
      const target7 = join(home7, '.inkstone')
      const externalSkill = join(root, 'external-skill')
      await mkdir(join(legacy7, 'yan'), { recursive: true })
      await writeFile(join(legacy7, 'yan', 'desktop.json'), '{}')
      await mkdir(join(legacy7, 'skills', 'regular'), { recursive: true })
      await writeFile(join(legacy7, 'skills', 'regular', 'SKILL.md'), 'internal')
      await mkdir(externalSkill, { recursive: true })
      await writeFile(join(externalSkill, 'SKILL.md'), 'external')
      await symlink(externalSkill, join(legacy7, 'skills', 'external'), 'junction')
      await symlink(join(legacy7, 'skills', 'regular'), join(legacy7, 'skills', 'internal'), 'junction')
      // A retry can already have the destination directory and thus take the copy path instead of renaming.
      await mkdir(join(target7, 'pi-agent', 'skills'), { recursive: true })
      await writeFile(join(target7, pathsMod.LEGACY_MIGRATION_PROGRESS), JSON.stringify({ version: 2, from: legacy7, choice: 'move', entries: ['yan', 'skills'] }))
      const plan7 = pathsMod.resolveLegacyMigrationTarget(legacy7, target7)
      const copied = await migMod.runLegacyPiMigration(plan7)
      ok(copied.ok && copied.choice === 'move' && !existsSync(join(legacy7, 'skills')), '续迁沿用原选择，在复制核对后才删除源技能目录', JSON.stringify(copied))
      ok(await readFile(join(target7, 'pi-agent', 'skills', 'external', 'SKILL.md'), 'utf8') === 'external' && existsSync(join(externalSkill, 'SKILL.md')), '复制回退保留指向外部的嵌套联接及其目标')
      ok(await readFile(join(target7, 'pi-agent', 'skills', 'internal', 'SKILL.md'), 'utf8') === 'internal', '指向被搬动目录的嵌套联接改指新位置')

      const legacy8 = join(root, 'home8', '.pi', 'agent')
      const target8 = join(root, 'home8', '.inkstone')
      const prompts8 = join(legacy8, 'prompts', 'shared')
      const skills8 = join(legacy8, 'skills')
      const yan8 = join(legacy8, 'yan')
      await mkdir(prompts8, { recursive: true })
      await mkdir(skills8, { recursive: true })
      await mkdir(yan8, { recursive: true })
      await writeFile(join(prompts8, 'guide.md'), 'shared')
      await writeFile(join(yan8, 'desktop.json'), '{}')
      await symlink(prompts8, join(skills8, 'linked-guide'), 'junction')
      await symlink(prompts8, join(yan8, 'linked-guide'), 'junction')
      const directMove = await migMod.runLegacyPiMigration(pathsMod.resolveLegacyMigrationTarget(legacy8, target8), undefined, 'move')
      ok(directMove.ok && !existsSync(skills8) && !existsSync(yan8), '同盘迁移确认完整后不在旧位置留副本', JSON.stringify(directMove))
      ok(await readFile(join(target8, 'pi-agent', 'skills', 'linked-guide', 'guide.md'), 'utf8') === 'shared', '同盘迁移保住 pi 目录里指向另一个迁移目录的联接')
      ok(await readFile(join(target8, 'yan', 'linked-guide', 'guide.md'), 'utf8') === 'shared', '砚的 yan 目录同样保住内部迁移联接')
      const topFrom = join(root, 'top-from')
      const topPi = join(root, 'top-pi')
      const topDone = join(root, 'top-done.json')
      await mkdir(join(topFrom, 'themes'), { recursive: true })
      await mkdir(topPi, { recursive: true })
      await writeFile(join(topFrom, 'AGENTS.md'), '旧指令')
      await writeFile(join(topFrom, 'SYSTEM.md'), '旧系统')
      await writeFile(join(topFrom, 'themes', 'a.json'), '{}')
      await writeFile(join(topPi, 'SYSTEM.md'), '新系统')
      ok(await migMod.topUpPiFiles(topFrom, topPi, topDone) === 2, '补拷只拷缺失的指令与主题')
      ok(await readFile(join(topPi, 'SYSTEM.md'), 'utf8') === '新系统' && await readFile(join(topPi, 'AGENTS.md'), 'utf8') === '旧指令', '已有文件不被覆盖')
      rmSync(join(topPi, 'AGENTS.md'))
      ok(await migMod.topUpPiFiles(topFrom, topPi, topDone) === 0 && !existsSync(join(topPi, 'AGENTS.md')), '补拷只做一次，删掉的文件不再回来')
      ok(await readFile(join(topFrom, 'AGENTS.md'), 'utf8') === '旧指令', '来源保持不动')
    })
  } finally {
    restoreEnv()
  }
})

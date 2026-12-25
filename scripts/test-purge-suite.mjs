import { runSuite } from './lib/test-suite.mjs'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { purge } from '../resources/purge-data.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { existsSync, lstatSync, symlinkSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

await runSuite(import.meta.url, async (ok, compile) => {
  // purge-data-protection
  {
    await withTestDir('yan-purge-protected-', async (root) => {
        const home = join(root, 'home')
        const env = { USERPROFILE: home, APPDATA: join(root, 'app'), LOCALAPPDATA: join(root, 'local') }
        const pi = join(home, '.pi', 'agent')
        const sessions = join(pi, 'sessions')
        await mkdir(sessions, { recursive: true })
        await writeFile(join(pi, 'auth.json'), '{}')
        await writeFile(join(sessions, 'desktop.json'), '{}')
        const dry = (overrides) => purge({ ...env, ...overrides }, { dryRun: true })
        const protectedTarget = (overrides, path) => {
          const result = dry(overrides)
          return result.failed.length === 0 && result.skipped.some((item) => item.path === path && item.reason === 'standalone-pi')
        }
        ok(protectedTarget({ YAN_PI_DIR: pi }, pi), '显式指定的全局 pi 不可删除')
        ok(protectedTarget({ YAN_DATA_DIR: sessions }, sessions), '全局 pi 的子目录不可删除')
        const parent = join(home, '.pi')
        ok(protectedTarget({ YAN_USER_DATA: parent }, parent), '不能通过父目录删除全局 pi')
        const alias = join(root, 'alias')
        await symlink(parent, alias, 'junction')
        const indirect = join(alias, 'agent')
        ok(protectedTarget({ YAN_PI_DIR: indirect }, indirect), '中间目录是联接时仍保护真实路径')
        const userData = join(env.APPDATA, 'yan-desktop')
        await mkdir(userData, { recursive: true })
        await writeFile(join(userData, 'data-root.json'), JSON.stringify({ root: indirect }))
        ok(protectedTarget({}, indirect), '迁移指针不能绕过独立 pi 保护')
        const custom = join(root, 'other-agent')
        await mkdir(join(custom, 'sessions'), { recursive: true })
        ok(dry({ YAN_PI_DIR: custom }).removed.some((item) => item.path === custom), '明确独立的砚目录仍可清理')
        ok(protectedTarget({ PI_CODING_AGENT_DIR: custom, YAN_PI_DIR: custom }, custom), '同时由独立 pi 使用的自定义路径不可删除')
        const relocatedHome = join(root, 'moved')
        await mkdir(join(relocatedHome, '.pi'), { recursive: true })
        await symlink(custom, join(relocatedHome, '.pi', 'agent'), 'junction')
        ok(protectedTarget({ USERPROFILE: relocatedHome, YAN_PI_DIR: custom }, custom), '独立 pi 自身是联接时也保护它指向的目录')
      })
  }
  // purge-data
  {
    console.log('\n--- 卸载时清理本机数据（解耦全局 pi + 悬空联接 + 迁移前备份） ---')
    const { purge, purgeTargets } = await import(pathToFileURL(resolve('resources/purge-data.mjs')).href)
    await withTestDir('yan-purge-', async (root) => {
        const home = join(root, 'home')
        const env = { USERPROFILE: home, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local') }

        const targets = purgeTargets(env)
        ok(targets.find((item) => item.kind === 'inkstone-root')?.path === join(home, '.inkstone'), '默认独立数据根取 ~/.inkstone')
        ok(!targets.some((item) => item.path.includes('.pi')), '默认卸载绝不触碰全局 ~/.pi/agent')
        ok(targets.find((item) => item.kind === 'user-data')?.path === join(root, 'roaming', 'yan-desktop'), '默认用户数据取 APPDATA/yan-desktop')
        ok(targets.find((item) => item.kind === 'updater-cache')?.path === join(root, 'local', 'yan-desktop-updater'), '默认更新缓存取 LOCALAPPDATA/yan-desktop-updater')
        ok(targets.length === 3, '默认只有三项')

        const custom = purgeTargets({ ...env, YAN_PI_DIR: join(root, 'elsewhere', 'agent'), YAN_USER_DATA: join(root, 'ud'), YAN_DATA_DIR: join(root, 'yd') })
        ok(custom.find((item) => item.kind === 'pi-agent')?.path === join(root, 'elsewhere', 'agent'), 'YAN_PI_DIR 显式覆盖时单独列出')
        ok(custom.some((item) => item.kind === 'user-data' && item.path === join(root, 'ud')), 'YAN_USER_DATA 覆盖用户数据')
        ok(custom.some((item) => item.kind === 'yan-data' && item.path === join(root, 'yd')), 'YAN_DATA_DIR 在别处时单独列为一项')

        // Plain inkstone root + untouched global ~/.pi/agent
        await mkdir(join(home, '.pi', 'agent', 'sessions'), { recursive: true })
        await writeFile(join(home, '.pi', 'agent', 'auth.json'), '{"global":"keep"}')
        await mkdir(join(home, '.inkstone', 'pi-agent', 'sessions'), { recursive: true })
        await mkdir(join(home, '.inkstone', 'yan'), { recursive: true })
        await writeFile(join(home, '.inkstone', 'pi-agent', 'sessions', 'a.jsonl'), '{}')
        await mkdir(join(home, '.inkstone.迁移前备份-1700000000000', 'yan'), { recursive: true })
        await writeFile(join(home, '.inkstone.迁移前备份-1700000000000', 'yan', 'desktop.json'), '{}')
        await mkdir(join(env.APPDATA, 'yan-desktop'), { recursive: true })
        await writeFile(join(env.APPDATA, 'yan-desktop', 'Preferences'), '{}')
        await mkdir(join(env.LOCALAPPDATA, 'yan-desktop-updater'), { recursive: true })
        await writeFile(join(env.LOCALAPPDATA, 'yan-desktop-updater', 'installer.exe'), 'x')

        const plain = purge(env)
        ok(plain.failed.length === 0, '普通目录没有失败项', JSON.stringify(plain.failed))
        ok(!existsSync(join(home, '.inkstone')), '独立根目录 .inkstone 已删除')
        ok(!existsSync(join(home, '.inkstone.迁移前备份-1700000000000')), '迁移前备份目录一并删除')
        ok(!existsSync(join(env.APPDATA, 'yan-desktop')), '用户数据已删除')
        ok(!existsSync(join(env.LOCALAPPDATA, 'yan-desktop-updater')), '更新缓存已删除')
        ok(existsSync(join(home, '.pi', 'agent', 'auth.json')), '全局 ~/.pi/agent 原样保留，绝不误删')

        // data-root.json pointer cleanup
        const movedTarget = join(root, 'moved-inkstone')
        await mkdir(join(movedTarget, 'yan'), { recursive: true })
        await writeFile(join(movedTarget, 'yan', 'desktop.json'), '{}')
        const home2 = join(root, 'home2')
        const roaming2 = join(root, 'roaming2')
        await mkdir(join(roaming2, 'yan-desktop'), { recursive: true })
        await writeFile(join(roaming2, 'yan-desktop', 'data-root.json'), JSON.stringify({ version: 1, root: movedTarget }))
        const moved = purge({ USERPROFILE: home2, APPDATA: roaming2, LOCALAPPDATA: join(root, 'local2') })
        ok(moved.removed.some((item) => item.kind === 'inkstone-root' && item.path === resolve(movedTarget)), '通过 data-root.json 删除迁移后的目录')
        ok(!existsSync(movedTarget), '迁移后的真实目录已清空')

        // Dangling junction cleanup
        const homeDangling = join(root, 'home-dangling')
        const missingTarget = join(root, 'unplugged-drive-target')
        await mkdir(missingTarget, { recursive: true })
        await mkdir(homeDangling, { recursive: true })
        symlinkSync(missingTarget, join(homeDangling, '.inkstone'), 'junction')
        await rm(missingTarget, { recursive: true, force: true })
        const dangling = purge({ USERPROFILE: homeDangling, APPDATA: join(root, 'roaming-d'), LOCALAPPDATA: join(root, 'local-d') })
        ok(dangling.removed.some((item) => item.kind === 'inkstone-root' && item.reason === 'dangling-link'), '悬空 Junction 被识别并清理')
        let stillExists = true
        try { lstatSync(join(homeDangling, '.inkstone')) } catch { stillExists = false }
        ok(!stillExists, '悬空 Junction 链接本身已移除')

        // Protected path refusal
        const guardRoot = join(root, 'guard')
        const home3 = join(root, 'home3')
        await mkdir(join(guardRoot, 'roaming'), { recursive: true })
        await mkdir(home3, { recursive: true })
        symlinkSync(guardRoot, join(home3, '.inkstone'), 'junction')
        const guarded = purge({ USERPROFILE: home3, APPDATA: join(guardRoot, 'roaming'), LOCALAPPDATA: join(root, 'local3') })
        ok(guarded.skipped.some((item) => item.kind === 'inkstone-root' && item.reason === 'contains-protected-path'), '包含 AppData 的目标被拒绝')
        ok(existsSync(guardRoot), '受保护目录没有被删除')

        // Unexpected content refusal
        const home4 = join(root, 'home4')
        await mkdir(join(home4, '.inkstone'), { recursive: true })
        await writeFile(join(home4, '.inkstone', 'notes.txt'), 'x')
        const foreign = purge({ USERPROFILE: home4, APPDATA: join(root, 'roaming4'), LOCALAPPDATA: join(root, 'local4') })
        ok(foreign.skipped.some((item) => item.kind === 'inkstone-root' && item.reason === 'unexpected-content'), '内容不像砚的数据时跳过')
        ok(existsSync(join(home4, '.inkstone', 'notes.txt')), '跳过的目录原样保留')

        // Dry run
        const home6 = join(root, 'home6')
        await mkdir(join(home6, '.inkstone', 'pi-agent'), { recursive: true })
        await mkdir(join(root, 'roaming6', 'yan-desktop'), { recursive: true })
        await writeFile(join(root, 'roaming6', 'yan-desktop', 'Preferences'), '{}')
        const dryEnv = { USERPROFILE: home6, APPDATA: join(root, 'roaming6'), LOCALAPPDATA: join(root, 'local6') }
        const dry = purge(dryEnv, { dryRun: true })
        ok(dry.removed.length === 2, '干跑列出待删目录', `removed=${dry.removed.length}`)
        ok(existsSync(join(home6, '.inkstone')), '干跑不删除 .inkstone 目录')
        ok(existsSync(join(root, 'roaming6', 'yan-desktop', 'Preferences')), '干跑不删除用户数据')

        const absent = purge({ USERPROFILE: join(root, 'home5'), APPDATA: join(root, 'roaming5'), LOCALAPPDATA: join(root, 'local5') })
        ok(absent.failed.length === 0, '目录不存在不算失败')
        ok(absent.skipped.every((item) => item.reason === 'missing'), '目录不存在记为 missing')
      })
  }
})

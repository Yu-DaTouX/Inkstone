import './lib/test-isolate.mjs'
import { existsSync, symlinkSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  console.log('\n--- 卸载时清理本机数据 ---')
  const { purge, purgeTargets } = await import(pathToFileURL(resolve('resources/purge-data.mjs')).href)
  const root = await mkdtemp(join(tmpdir(), 'yan-purge-'))
  try {
    const home = join(root, 'home')
    const env = { USERPROFILE: home, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local') }

    const targets = purgeTargets(env)
    ok(targets.find((item) => item.kind === 'pi-agent')?.path === join(home, '.pi', 'agent'), '默认 pi 目录取 ~/.pi/agent')
    ok(targets.find((item) => item.kind === 'user-data')?.path === join(root, 'roaming', 'yan-desktop'), '默认用户数据取 APPDATA/yan-desktop')
    ok(targets.find((item) => item.kind === 'updater-cache')?.path === join(root, 'local', 'yan-desktop-updater'), '默认更新缓存取 LOCALAPPDATA/yan-desktop-updater')
    ok(targets.length === 3, '默认只有三项')

    const custom = purgeTargets({ ...env, YAN_PI_DIR: join(root, 'elsewhere', 'agent'), YAN_USER_DATA: join(root, 'ud'), YAN_DATA_DIR: join(root, 'yd') })
    ok(custom.find((item) => item.kind === 'pi-agent')?.path === join(root, 'elsewhere', 'agent'), 'YAN_PI_DIR 覆盖 pi 目录')
    ok(custom.some((item) => item.kind === 'user-data' && item.path === join(root, 'ud')), 'YAN_USER_DATA 覆盖用户数据')
    ok(custom.some((item) => item.kind === 'yan-data' && item.path === join(root, 'yd')), '数据目录在别处时单独列为一项')
    ok(!purgeTargets({ ...env, YAN_DATA_DIR: join(home, '.pi', 'agent', 'yan') }).some((item) => item.kind === 'yan-data'), '数据目录在 pi 目录内时不重复')

    await mkdir(join(home, '.pi', 'agent', 'sessions'), { recursive: true })
    await writeFile(join(home, '.pi', 'agent', 'sessions', 'a.jsonl'), '{}')
    await mkdir(join(env.APPDATA, 'yan-desktop'), { recursive: true })
    await writeFile(join(env.APPDATA, 'yan-desktop', 'Preferences'), '{}')
    await mkdir(join(env.LOCALAPPDATA, 'yan-desktop-updater'), { recursive: true })
    await writeFile(join(env.LOCALAPPDATA, 'yan-desktop-updater', 'installer.exe'), 'x')
    const plain = purge(env)
    ok(plain.failed.length === 0, '普通目录没有失败项', JSON.stringify(plain.failed))
    ok(plain.removed.length === 3, '普通目录三项都删除', `removed=${plain.removed.length}`)
    ok(!existsSync(join(home, '.pi', 'agent')), 'pi 目录已删除')
    ok(!existsSync(join(env.APPDATA, 'yan-desktop')), '用户数据已删除')
    ok(!existsSync(join(env.LOCALAPPDATA, 'yan-desktop-updater')), '更新缓存已删除')
    ok(!existsSync(join(home, '.pi')), '空的 .pi 目录一并删除')

    const movedTarget = join(root, 'moved-agent')
    await mkdir(join(movedTarget, 'sessions'), { recursive: true })
    await writeFile(join(movedTarget, 'sessions', 'b.jsonl'), '{}')
    await writeFile(join(movedTarget, 'sessions', 'keep.txt'), 'x')
    const home2 = join(root, 'home2')
    await mkdir(join(home2, '.pi'), { recursive: true })
    symlinkSync(movedTarget, join(home2, '.pi', 'agent'), 'junction')
    const moved = purge({ USERPROFILE: home2, APPDATA: join(root, 'roaming2'), LOCALAPPDATA: join(root, 'local2') })
    ok(moved.removed.some((item) => item.kind === 'pi-agent'), '迁移过的数据被删除')
    ok(!existsSync(movedTarget), '迁移后的真实目录已清空')
    ok(!existsSync(join(home2, '.pi', 'agent')), '目录联接本身已移除')
    ok(!existsSync(join(home2, '.pi')), '空的 .pi 目录一并删除')

    const guardRoot = join(root, 'guard')
    const home3 = join(root, 'home3')
    await mkdir(join(guardRoot, 'roaming'), { recursive: true })
    await mkdir(join(home3, '.pi'), { recursive: true })
    symlinkSync(guardRoot, join(home3, '.pi', 'agent'), 'junction')
    const guarded = purge({ USERPROFILE: home3, APPDATA: join(guardRoot, 'roaming'), LOCALAPPDATA: join(root, 'local3') })
    ok(guarded.skipped.some((item) => item.kind === 'pi-agent' && item.reason === 'contains-protected-path'), '包含 AppData 的目标被拒绝')
    ok(existsSync(guardRoot), '受保护目录没有被删除')
    ok(existsSync(join(home3, '.pi', 'agent')), '被拒绝的联接保留')

    const home4 = join(root, 'home4')
    await mkdir(join(home4, '.pi', 'agent'), { recursive: true })
    await writeFile(join(home4, '.pi', 'agent', 'notes.txt'), 'x')
    const foreign = purge({ USERPROFILE: home4, APPDATA: join(root, 'roaming4'), LOCALAPPDATA: join(root, 'local4') })
    ok(foreign.skipped.some((item) => item.kind === 'pi-agent' && item.reason === 'unexpected-content'), '内容不像砚的数据时跳过')
    ok(existsSync(join(home4, '.pi', 'agent', 'notes.txt')), '跳过的目录原样保留')

    const home6 = join(root, 'home6')
    await mkdir(join(home6, '.pi', 'agent', 'sessions'), { recursive: true })
    await mkdir(join(root, 'roaming6', 'yan-desktop'), { recursive: true })
    await writeFile(join(root, 'roaming6', 'yan-desktop', 'Preferences'), '{}')
    const dryEnv = { USERPROFILE: home6, APPDATA: join(root, 'roaming6'), LOCALAPPDATA: join(root, 'local6') }
    const dry = purge(dryEnv, { dryRun: true })
    ok(dry.removed.length === 2, '干跑列出待删目录', `removed=${dry.removed.length}`)
    ok(existsSync(join(home6, '.pi', 'agent')), '干跑不删除 pi 目录')
    ok(existsSync(join(root, 'roaming6', 'yan-desktop', 'Preferences')), '干跑不删除用户数据')

    await mkdir(join(home6, '.pi', 'agent', 'sessions'), { recursive: true })
    const absent = purge({ USERPROFILE: join(root, 'home5'), APPDATA: join(root, 'roaming5'), LOCALAPPDATA: join(root, 'local5') })
    ok(absent.failed.length === 0, '目录不存在不算失败')
    ok(absent.skipped.every((item) => item.reason === 'missing'), '目录不存在记为 missing')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

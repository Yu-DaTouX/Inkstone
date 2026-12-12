import './lib/test-isolate.mjs'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { purge } from '../resources/purge-data.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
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
})

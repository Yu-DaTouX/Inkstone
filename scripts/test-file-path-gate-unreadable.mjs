import './lib/test-isolate.mjs'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

function deny(path, kind) {
  if (process.platform === 'win32') {
    return spawnSync('icacls', [path, '/deny', `${process.env.USERNAME}:(${kind === 'dir' ? 'RD' : 'R'})`], { encoding: 'utf8' }).status === 0
  }
  try { chmodSync(path, 0); return true } catch { return false }
}

function allow(path) {
  if (process.platform === 'win32') spawnSync('icacls', [path, '/remove:d', process.env.USERNAME], { encoding: 'utf8' })
  else try { chmodSync(path, 0o755) } catch {}
}

function readable(path) {
  try { readFileSync(path); return true } catch { return false }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const now = await compile('src/main/file-path-gate.ts', { platform: 'node' })

  const base = mkdtempSync(join(tmpdir(), 'inkstone-gate-'))
  const root = join(base, 'root')
  const outside = join(base, 'outside')
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, 'locked-dir'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(root, 'src', 'a.ts'), 'a')
  writeFileSync(join(root, 'locked.txt'), 'x')
  writeFileSync(join(root, 'locked-dir', 'inner.txt'), 'y')
  writeFileSync(join(outside, 'b.ts'), 'b')
  const lockedFile = deny(join(root, 'locked.txt'), 'file')
  const lockedDir = deny(join(root, 'locked-dir'), 'dir')
  try {
    for (const target of ['\\\\server\\share\\a.txt', '//server/share/a.txt']) {
      const blocked = await now.scopedPath(root, target, { allowAbsolute: true })
      ok(blocked.ok === false && blocked.reason === 'invalid', `网络路径仍被拦截：${target}`, JSON.stringify(blocked))
    }
    const missing = await now.scopedPath(root, 'src/missing.ts')
    ok(missing.reason === 'missing' && missing.creatable === true, '真的不存在仍报 missing，creatable 照旧')
    const rootGone = await now.scopedPath(join(base, 'no-root'), 'a.ts')
    ok(rootGone.reason === 'root_missing', '根目录不存在仍报 root_missing')
    if (lockedFile && !readable(join(root, 'locked.txt'))) {
      const locked = await now.scopedPath(root, 'locked.txt')
      ok(locked.ok === false && locked.reason === 'unreadable', '没有读权限的文件报 unreadable，不再说不存在', JSON.stringify(locked))
    } else console.log('  - 跳过：当前环境造不出读不了的文件（提升的权限会绕过拒绝访问）')
    if (process.platform === 'win32' || lockedDir) console.log(`  · 目录去掉列目录权限：${lockedDir ? '已设置' : '未设置'}`)
  } finally {
    allow(join(root, 'locked.txt'))
    allow(join(root, 'locked-dir'))
    rmSync(base, { recursive: true, force: true })
  }
})

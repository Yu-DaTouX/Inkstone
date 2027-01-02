import { runSuite, initGitRepo } from './lib/test-suite.mjs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// 影子仓库自己的毛病不能连累项目，也不能让项目从此没有存档
await runSuite(import.meta.url, async (ok, compile, { tempDir, withEnv }) => {
  const cp = await compile('src/main/checkpoints.ts')
  const text = (path) => readFile(path, 'utf8').catch(() => null)

  {
    const upstream = await initGitRepo(await tempDir('yan-shadow-sub-'), { 'x.ts': 'x1\n' })
    const { dir, git } = await initGitRepo(await tempDir('yan-shadow-'), { 'a.ts': 'a1\n' })
    git(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', upstream.dir, 'sub'])
    git(['commit', '-q', '-m', 'sub'])
    const link = await text(join(dir, 'sub/.git'))
    const config = join(await tempDir('yan-shadow-config-'), 'gitconfig')
    await writeFile(config, '[submodule]\n\trecurse = true\n\tactive = .\n')
    await withEnv({ GIT_CONFIG_GLOBAL: config }, async () => {
      const record = await cp.captureCheckpoint(dir, 's', '改子模块', 60_000)
      await writeFile(join(dir, 'a.ts'), 'a2\n')
      await writeFile(join(dir, 'sub/x.ts'), 'x2\n')
      git(['-C', 'sub', 'commit', '-q', '-am', 'x2'])
      const back = await cp.restoreCheckpoint(dir, record.id, 's')
      ok(back.ok && await text(join(dir, 'a.ts')) === 'a1\n', '用户让 Git 带上子模块一起动：回到这里照常', back.error)
      ok(await text(join(dir, 'sub/.git')) === link && await text(join(dir, 'sub/x.ts')) === 'x2\n', '子模块不动，还连着原来的仓库')
    })
  }

  for (const [name, bytes] of [['清空', Buffer.alloc(0)], ['写成一片零', Buffer.alloc(800)]]) {
    const { dir } = await initGitRepo(await tempDir('yan-shadow-'), { 'a.ts': 'a1\n' })
    const first = await cp.captureCheckpoint(dir, 's', '断电之前', 60_000)
    const root = join(process.env.YAN_DATA_DIR, 'checkpoints')
    const stored = (await Promise.all((await readdir(root)).map(async (id) => ({ id, ...JSON.parse(await readFile(join(root, id, 'index.json'), 'utf8')) })))).find((item) => item.cwd === dir)
    await writeFile(join(root, stored.id, 'repo.git/index'), bytes)
    await writeFile(join(dir, 'a.ts'), 'a2\n')
    const second = await cp.captureCheckpoint(dir, 's', '断电之后', 60_000)
    ok(second, `断电把影子索引${name}：重建索引，之后照样有存档`)
    await writeFile(join(dir, 'a.ts'), 'a3\n')
    ok((await cp.restoreCheckpoint(dir, second.id, 's')).ok && await text(join(dir, 'a.ts')) === 'a2\n' && (await cp.restoreCheckpoint(dir, first.id, 's')).ok && await text(join(dir, 'a.ts')) === 'a1\n', '断电前后的存档都还能用')
  }
})

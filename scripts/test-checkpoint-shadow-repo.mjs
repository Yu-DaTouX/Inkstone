import { runSuite, initGitRepo } from './lib/test-suite.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// 影子仓库自己的毛病不能连累项目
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
})

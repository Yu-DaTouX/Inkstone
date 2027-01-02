import { runSuite, sleep } from './lib/test-suite.mjs'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// 项目文件夹里放着砚自己的存档和会话：回退会连它们一起退掉
await runSuite(import.meta.url, async (ok, _compile, { withEnv, tempDir, compileInline }) => {
  const load = () => compileInline(['checkpoints', 'turn-undo', 'workspace-activity'].map((name) => `export * from './src/main/${name}'`).join('\n'))
  const exists = (path) => access(path).then(() => true, () => false)
  const put = async (path, content) => {
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, content)
  }
  const inside = async (root, run) => withEnv({ YAN_DATA_DIR: join(root, 'yan'), YAN_PI_DIR: join(root, 'pi-agent') }, async () => run(await load()))

  await inside(await tempDir('yan-own-data-'), async (cp) => {
    const root = join(process.env.YAN_DATA_DIR, '..')
    const old = join(root, 'pi-agent/sessions/old.jsonl'), fresh = join(root, 'pi-agent/sessions/new.jsonl')
    await put(old, '第一句\n')
    const record = await cp.captureCheckpoint(root, 's', '改一下配置', 60_000)
    await sleep(5)
    const work = cp.beginWork('s', root, true)
    await put(old, '第一句\n第二句\n')
    await put(fresh, '别的会话\n')
    work.end('s')
    await cp.noteTurnEnd(root, 's', 60_000)
    if (record) {
      await cp.undoTurn(root, record.id, 's', { files: [] })
      await cp.restoreCheckpoint(root, record.id, 's')
    }
    ok(await exists(fresh) && await readFile(old, 'utf8').catch(() => '') === '第一句\n第二句\n', '把砚的数据文件夹当项目打开：撤销和回到这里都不退掉会话记录')
    ok(!record && (await cp.listCheckpoints(root, 's')).length === 0, '这种文件夹不做检查点')
  })

  await inside(join(await tempDir('yan-own-data-'), 'app/.tmp'), async (cp) => {
    const project = join(process.env.YAN_DATA_DIR, '../..')
    await put(join(project, '.gitignore'), '.tmp/\n')
    await put(join(project, 'a.ts'), 'a1\n')
    const record = await cp.captureCheckpoint(project, 's', '改 a', 60_000)
    await put(join(project, 'a.ts'), 'a2\n')
    ok(record && (await cp.restoreCheckpoint(project, record.id, 's')).ok && await readFile(join(project, 'a.ts'), 'utf8') === 'a1\n', '数据文件夹被忽略：不进存档，照常能回到这里')
  })
})

import './lib/test-isolate.mjs'
import { mkdir, readFile, readdir, rename, writeFile, appendFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'
import { withTestDir } from './lib/test-env.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { syncMagpieUsage } = await compile('src/main/magpie-usage.ts')
  await withTestDir('inkstone-magpie-', async base => {
    const root = join(base, 'old')
    const main = join(root, 'pi-agent', 'sessions', 'project')
    const sub = join(root, 'yan', 'subagents', 'sessions', 'run')
    const out = join(base, 'export')
    const sync = dir => syncMagpieUsage([join(dir, 'pi-agent', 'sessions'), join(dir, 'yan', 'subagents', 'sessions')], out)
    const rows = async () => (await Promise.all((await readdir(out)).filter(name => name.endsWith('.jsonl')).map(name => readFile(join(out, name), 'utf8')))).join('').trim().split('\n').map(line => JSON.parse(line))
    for (const dir of [main, sub]) await mkdir(dir, { recursive: true })
    const timestamp = new Date().toISOString()
    const header = JSON.stringify({ type: 'session', timestamp, parentSession: 'SECRET', cwd: 'SECRET' }) + '\n'
    const reply = JSON.stringify({ type: 'message', timestamp, message: { role: 'assistant', provider: 'demo', model: 'probe', content: 'SECRET', usage: { input: 10, output: 3, cacheRead: 5, extra: 'SECRET' } } }) + '\n'
    await writeFile(join(main, 'time_a.jsonl'), header + reply.replace(timestamp, '2020-01-01T00:00:00Z') + reply)
    await writeFile(join(sub, 'time_b.jsonl'), header + reply + 'broken\n')
    await writeFile(join(sub, 'time_a.jsonl'), header + reply)
    await sync(root)
    const first = await rows()
    ok(first.length === 4 && first.filter(r => r.usage?.input === 10).length === 2, '主会话和子 Agent 合并，跳过分叉前的历史、坏行与重复文件')
    ok(!JSON.stringify(first).includes('SECRET'), '不导出正文、路径或未知 usage 字段')
    const moved = join(base, '迁移 目录')
    await rename(root, moved)
    await sync(moved)
    ok((await rows()).length === 4, '切换数据根目录后不会重复')
    await appendFile(join(moved, 'pi-agent', 'sessions', 'project', 'time_a.jsonl'), reply)
    await unlink(join(moved, 'yan', 'subagents', 'sessions', 'run', 'time_b.jsonl'))
    await sync(moved)
    ok((await rows()).length === 3, '更新追加的请求并移除已删除的会话')
  })
})

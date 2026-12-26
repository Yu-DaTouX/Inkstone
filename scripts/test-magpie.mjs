import './lib/test-isolate.mjs'
import { appendFile, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'
import { withTestDir } from './lib/test-env.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { syncMagpieUsage, removeMagpieUsage, magpieSessionFileName } = await compile('src/main/magpie-usage.ts')

  ok(magpieSessionFileName('2026-12-26T01-00-00Z_uuid-1.jsonl') === '2026-12-26T01-00-00Z_uuid-1.jsonl', '标准 Pi 文件名原样保留，确保 Magpie 会话 ID 对齐')
  ok(magpieSessionFileName('plain.jsonl') === 'inkstone_plain.jsonl', '无下划线文件名自动补前缀以被 Magpie 识别')

  await withTestDir('inkstone-magpie-', async base => {
    const root = join(base, 'old')
    const main = join(root, 'pi-agent', 'sessions', '--E--demo--')
    const sub = join(root, 'yan', 'subagents', 'sessions', 'sub-run')
    const piSessions = join(base, 'pi-home', 'sessions')
    const sibling = join(piSessions, '--E--existing--')
    const out = join(piSessions, 'inkstone')
    const sync = (dir, options) => syncMagpieUsage(
      [join(dir, 'pi-agent', 'sessions'), join(dir, 'yan', 'subagents', 'sessions')],
      out,
      options
    )
    const listJsonl = async () => (await readdir(out)).filter(name => name.endsWith('.jsonl')).sort()

    for (const dir of [main, sub, sibling]) await mkdir(dir, { recursive: true })
    const timestamp = new Date().toISOString()
    const mkSession = (id, cwd, title, input) => [
      JSON.stringify({ type: 'session', version: 3, id, timestamp, cwd }),
      JSON.stringify({ type: 'session_info', id: 'si1', parentId: null, timestamp, name: title }),
      JSON.stringify({ type: 'message', id: 'm1', parentId: 'si1', timestamp, message: {
        role: 'assistant', provider: 'openai-codex', model: 'gpt-5.3-codex', durationMs: 1800,
        content: [{ type: 'text', text: 'reply ' + id }],
        usage: { input, output: 12, cacheRead: 34, cacheWrite: 0 }
      } })
    ].join('\n') + '\n'

    // Main session, subagent session, duplicate across roots, no-underscore session, and sibling duplicate
    await writeFile(join(main, '2026-12-26T01-00-00Z_aaa.jsonl'), mkSession('aaa', 'E:\\demo', 'Main Title', 100))
    await writeFile(join(main, '2026-12-26T01-00-00Z_dup.jsonl'), mkSession('dup', 'E:\\existing', 'Dup Title', 200))
    await writeFile(join(sibling, '2026-12-26T00-00-00Z_dup.jsonl'), mkSession('dup', 'E:\\existing', 'Dup Title', 200))
    await writeFile(join(sub, '2026-12-26T02-00-00Z_bbb.jsonl'), mkSession('bbb', 'E:\\demo', 'Sub Title', 300))
    await writeFile(join(sub, '2026-12-26T01-00-00Z_aaa.jsonl'), mkSession('aaa', 'E:\\demo', 'Duplicate In Sub', 999))
    await writeFile(join(sub, 'plain.jsonl'), mkSession('plain', 'E:\\demo', 'Plain Title', 400))

    // Seed a leftover temp file to verify cleanup
    await mkdir(out, { recursive: true })
    await writeFile(join(out, '.inkstone-magpie-tmp-leftover'), 'junk')

    await sync(root, { dedupeSiblings: true })
    const firstFiles = await listJsonl()
    ok(
      JSON.stringify(firstFiles) === JSON.stringify([
        '2026-12-26T01-00-00Z_aaa.jsonl',
        '2026-12-26T02-00-00Z_bbb.jsonl',
        'inkstone_plain.jsonl'
      ]),
      '合并主会话和子 Agent，保留原文件名，跳过跨根重复与兄弟目录已存在会话'
    )
    ok(!(await readdir(out)).some(name => name.startsWith('.inkstone-magpie-tmp-')), '自动清理残留临时文件')

    const mirroredMain = await readFile(join(out, '2026-12-26T01-00-00Z_aaa.jsonl'), 'utf8')
    ok(
      mirroredMain.includes('"cwd":"E:\\\\demo"') && mirroredMain.includes('"durationMs":1800') && mirroredMain.includes('reply aaa'),
      '保留完整会话结构（cwd、标题、耗时与消息内容），与 Magpie 其他 Agent 一致'
    )

    // Move data root: no duplicate files
    const moved = join(base, '迁移 目录')
    await rename(root, moved)
    await sync(moved, { dedupeSiblings: true })
    ok((await listJsonl()).length === 3, '切换数据根目录后不会重复')

    // Append new turn and delete one session
    const extraLine = JSON.stringify({ type: 'message', id: 'm2', parentId: 'm1', timestamp, message: {
      role: 'assistant', provider: 'openai-codex', model: 'gpt-5.3-codex', durationMs: 900,
      content: [{ type: 'text', text: 'second turn' }],
      usage: { input: 50, output: 10 }
    } }) + '\n'
    await appendFile(join(moved, 'pi-agent', 'sessions', '--E--demo--', '2026-12-26T01-00-00Z_aaa.jsonl'), extraLine)
    await unlink(join(moved, 'yan', 'subagents', 'sessions', 'sub-run', '2026-12-26T02-00-00Z_bbb.jsonl'))
    await sync(moved, { dedupeSiblings: true })

    const updatedFiles = await listJsonl()
    ok(updatedFiles.length === 2 && !updatedFiles.includes('2026-12-26T02-00-00Z_bbb.jsonl'), '移除已删除的会话链接')
    const updatedContent = await readFile(join(out, '2026-12-26T01-00-00Z_aaa.jsonl'), 'utf8')
    ok(updatedContent.includes('second turn'), '追加的新回合同步可见')

    const own = join(out, '2026-12-26T09-00-00Z_mine.jsonl')
    await writeFile(own, mkSession('mine', 'E:\\demo', 'Pi Title', 10))
    await sync(moved, { dedupeSiblings: true })
    ok((await listJsonl()).includes('2026-12-26T09-00-00Z_mine.jsonl'), '不删除用户自己放在同一目录的会话')
    await removeMagpieUsage(out)
    ok(JSON.stringify(await readdir(out)) === JSON.stringify(['2026-12-26T09-00-00Z_mine.jsonl']), '关闭同步只移除砚放进去的副本')
    ok((await readFile(join(moved, 'pi-agent', 'sessions', '--E--demo--', '2026-12-26T01-00-00Z_aaa.jsonl'), 'utf8')).includes('second turn'), '移除副本后原会话完好')
    await removeMagpieUsage(out)
    await unlink(own)
    await sync(moved, { dedupeSiblings: true })
    ok((await listJsonl()).length === 2, '重新开启后恢复同步')

    // Passing dirname(out) as a root must not self-loop or wipe unrelated files
    await syncMagpieUsage([piSessions], out, { dedupeSiblings: true })
    ok((await listJsonl()).length === 0 && (await readdir(sibling)).length === 1, '传入父目录时跳过自扫描且不影响兄弟目录')
  })
})

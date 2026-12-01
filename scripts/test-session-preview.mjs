import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ArtifactStore, SessionChainStore, createSessionPreview, historyPreviewVersion, takeSyncBaseline } = await compile(null, {
    stdin: {
      contents: `export { ArtifactStore } from './src/main/artifacts';
        export { SessionChainStore } from './src/main/session-chain-service';
        export { createSessionPreview, historyPreviewVersion } from './src/main/session-preview';
        export { takeSyncBaseline } from './src/main/sync-baseline';`,
      resolveDir: process.cwd()
    }
  })
  const root = await mkdtemp(join(tmpdir(), 'yan-preview-'))
  try {
    const path = join(root, 'head.jsonl')
    const previous = join(root, 'previous.jsonl')
    const timing = join(root, 'timing.jsonl')
    const artifacts = new ArtifactStore(join(root, 'artifacts'))
    const chains = new SessionChainStore({ root })
    await writeFile(path, '{"type":"session","id":"fixture"}\n')
    await writeFile(previous, '{"type":"session","id":"previous"}\n')
    let liveRun
    const revision = () => historyPreviewVersion(path, chains, artifacts, timing, liveRun)
    let reads = 0
    const peek = createSessionPreview(async () => {
      reads++
      return { messages: [{ id: 'm0', role: 'user', text: 'test' }], total: 1, bytes: 1, truncated: 0 }
    }, revision)
    const legacy = await peek(path)
    ok(legacy.messages.length === 1 && !legacy.version, '普通请求返回完整历史且不启用版本协商')
    const first = await peek(path, { ifVersion: null, trackSync: true })
    ok(!!first.version && first.messages.length === 1, '首次读取签发版本并保留完整历史')
    ok(takeSyncBaseline(path).ids[0] === 'm0', '首次读取设置同步基线')
    const hit = await peek(path, { ifVersion: first.version, trackSync: true })
    ok(hit.unchanged && !('messages' in hit) && reads === 2, '稳定版本仅传未变化标记，不再读取全量历史')
    ok(takeSyncBaseline(path).ids[0] === 'm0', '命中时恢复同步基线，不影响后续增量')

    await appendFile(path, '{}\n')
    const changed = await peek(path, { ifVersion: first.version })
    ok(changed.version !== first.version && changed.messages?.length === 1, '追加历史使旧版本失效')
    await chains.link(previous, path, null)
    const chained = await revision()
    ok(chained !== changed.version, '增加历史链段使旧版本失效')
    await appendFile(previous, '{}\n')
    const earlier = await revision()
    ok(earlier !== chained, '旧段被追加也使版本失效')

    await writeFile(timing, 'record\n')
    const timed = await revision()
    ok(timed !== earlier, '回合计时文件变化使版本失效')
    liveRun = 'new-run'
    const active = await revision()
    ok(active !== timed, '运行中计时过滤条件变化使版本失效')

    const dir = await artifacts.sessionDir(path)
    await mkdir(dir, { recursive: true })
    const asset = join(dir, 'demo.txt')
    const manifest = join(dir, 'manifest.json')
    await writeFile(manifest, JSON.stringify([{ messageId: 'm0', artifact: { path: asset, bytes: 1 } }]))
    const missing = await revision()
    ok(missing !== active, '新增成果记录使版本失效')
    await writeFile(asset, 'a')
    const available = await revision()
    ok(available !== missing, '已有成果从不可用变为可用时版本失效')
    await rm(asset)
    ok(await revision() === missing, '成果消失后还原不可用状态对应的版本')

    const racing = createSessionPreview(async () => {
      await appendFile(path, '{}\n')
      return legacy
    }, revision)
    ok(!(await racing(path, { ifVersion: null })).version, '读取过程中输入变动时不给该结果签发版本')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

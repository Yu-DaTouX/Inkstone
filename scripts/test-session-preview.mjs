import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { withTestDir } from './lib/test-env.mjs'
import { appendFile, mkdir, rm, writeFile } from 'node:fs/promises'

import { join } from 'node:path'

await runSuite(import.meta.url, async (ok, compile) => {
  const { ArtifactStore, SessionChainStore, createSessionPreview, historyPreviewVersion, takeSyncBaseline, restorePreviewText } = await compile(null, {
    stdin: {
      contents: `export { ArtifactStore } from './src/main/artifacts';
        export { SessionChainStore } from './src/main/session-chain-service';
        export { createSessionPreview, historyPreviewVersion } from './src/main/session-preview';
        export { restorePreviewText } from './src/renderer/src/state/session-message-merge';
        export { takeSyncBaseline } from './src/main/sync-baseline';`,
      resolveDir: process.cwd()
    }
  })
  await withTestDir('yan-preview-', async (root) => {
    const path = join(root, 'head.jsonl')
    const half = { messages: [{ id: 'm0', role: 'user', text: '完整' }], damaged: 'tail', total: 1, truncated: 0, bytes: 120 }
    let writing = true, version = 1
    const peekHalf = createSessionPreview(async () => half, async () => String(version), undefined, file => file === path && writing)
    for (const opts of [{ ifVersion: null }, { readOnlyPane: 'full' }]) {
      const busy = await peekHalf(path, opts)
      assert.equal(busy.damaged, undefined, '运行中未写完的最后一行不提示')
      assert.equal(busy.version, undefined)
      assert.deepEqual(busy.messages, half.messages)
    }
    writing = false
    assert.equal((await peekHalf(path, { ifVersion: null })).damaged, 'tail', '静止后不沿用运行中的判断')
    const moving = createSessionPreview(async () => half, async () => String(++version))
    assert.equal((await moving(path, { ifVersion: null })).damaged, undefined, '版本仍在变化不提示')
    const big = 'a'.repeat(4095) + '🙂' + '细节'.repeat(7500)
    const messages = Array.from({ length: 36 }, (_, i) => ({
      id: 'm' + i, role: 'assistant', text: big + i, thinking: big,
      toolCalls: [{ id: 'first', output: big + '原始' }, { id: 'second', output: big + i }, { id: 'small', output: 'ok' }]
    }))
    const original = { bytes: 3_000_000, total: messages.length, truncated: 0, messages }
    const readLarge = createSessionPreview(async () => original, async () => 'v')
    const packed = await readLarge(path, { shareTextBlocks: true, trackSync: true, ifVersion: null })
    ok(packed.sharedText && packed.messages[0].text === '' && messages[0].text === big + '0', '重复正文跨进程去重，不修改同步基线来源')
    assert.deepEqual(restorePreviewText(structuredClone(packed)), { ...original, version: 'v' })
    assert.deepEqual(await readLarge(path, { shareTextBlocks: true, trackSync: true, ifVersion: 'v' }), { unchanged: true })
    assert.equal(await readLarge(path), original)
    let pageEligible = true
    const split = createSessionPreview(async () => original, async () => 'split', async () =>
      pageEligible ? { ...original, messages: messages.slice(-2) } : null)
    await split(path, { trackSync: true, ifVersion: null })
    const tail = await split(path, { readOnlyPane: 'tail', shareTextBlocks: true })
    assert.equal(tail.partialTail, true)
    assert.equal(tail.messages.length, 2)
    assert.equal(tail.version, undefined)
    const fullPane = await split(path, { readOnlyPane: 'full', shareTextBlocks: true })
    assert.deepEqual(restorePreviewText(structuredClone(fullPane)), original)
    assert.equal(takeSyncBaseline(path).ids.length, messages.length, 'passive pane must not steal foreground sync baseline')
    pageEligible = false
    assert.equal(await split(path, { readOnlyPane: 'tail' }), original)
    const unique = { ...original, messages: [{ id: 'q', role: 'user', text: '独立'.repeat(3000) }] }
    assert.equal(await createSessionPreview(async () => unique, async () => 'v')(path, { shareTextBlocks: true }), unique)
    // 各工具输出带不同长度前缀，重复日志不落在固定字符边界上。
    const log = Array.from({ length: 300 }, (_, i) => `line ${i} ${'日志🙂'.repeat(22)}\n`).join('')
    const traces = { ...original, messages: Array.from({ length: 60 }, (_, i) => ({
      id: 'trace-' + i, role: 'assistant', text: '',
      toolCalls: [{ id: String(i), output: 'x'.repeat(i) + '\n' + log + i }]
    })) }
    const readTraces = createSessionPreview(async () => traces, async () => 'traces')
    const shared = await readTraces(path, { shareTextBlocks: true, readOnlyPane: 'full' })
    ok(shared.sharedText?.blocks.join('').length < log.length * 20, '行首错位的重复工具日志也能压缩')
    assert.deepEqual(restorePreviewText(structuredClone(shared)), traces)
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
  })
})

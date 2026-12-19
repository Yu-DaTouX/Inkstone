import './lib/test-isolate.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { importTestFile } from './lib/test-bundle.mjs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'



const ROOT = fileURLToPath(new URL('..', import.meta.url))
await withTestDir('yan-push-coalesce-', async (dir) => {
  const outfile = join(dir, 'push-coalesce.mjs')
  const { mergeMessagePatch, MessagePatchBatch, createFrameFlush } = await importTestFile(join(ROOT, 'src/renderer/src/state/push-coalesce.ts'), outfile)

  assert.deepEqual(
    mergeMessagePatch(undefined, { textDelta: '甲' }),
    { textDelta: '甲' },
    '没有待合并的补丁时原样返回'
  )

  const merged = mergeMessagePatch({ textDelta: '甲', thinkingDelta: '想' }, { textDelta: '乙', thinkingDelta: '考' })
  assert.equal(merged.textDelta, '甲乙', '同一条消息的两个 textDelta 按顺序拼接')
  assert.equal(merged.thinkingDelta, '想考', 'thinkingDelta 同样按顺序拼接')

  const withFields = mergeMessagePatch({ textDelta: '甲', error: 'x' }, { textDelta: '乙', error: undefined })
  assert.equal(withFields.textDelta, '甲乙', '拼接不影响其它字段')
  assert.equal(withFields.error, undefined, '后到的字段覆盖先到的字段')

  const plain = mergeMessagePatch({ status: 'streaming' }, { status: 'done' })
  assert.deepEqual(plain, { status: 'done' }, '不含增量的补丁按覆盖合并')
  assert.equal('textDelta' in plain, false, '没出现过就不凭空加 textDelta')

  const fullWins = mergeMessagePatch(
    { textDelta: '你', thinkingDelta: '想' },
    { text: '你好，世界！', thinking: '想清楚了', thinkingLive: false }
  )
  assert.deepEqual(fullWins, { text: '你好，世界！', thinking: '想清楚了', thinkingLive: false }, '同批全量 text/thinking 直接覆盖待合并的增量')
  assert.equal('textDelta' in fullWins, false, '全量文本不再附带增量，避免在旧文本后面拼接')
  assert.equal('thinkingDelta' in fullWins, false, 'thinking 同理')

  const fullThenDelta = mergeMessagePatch({ text: '全文' }, { textDelta: '尾' })
  assert.deepEqual(fullThenDelta, { text: '全文尾' }, '全量之后的增量并入全量文本，不留下会被旧文本覆盖的 textDelta')

  const batch = new MessagePatchBatch()
  batch.add('m1', { textDelta: 'a' })
  batch.add('m1', { textDelta: 'b' })
  batch.add('m2', { thinkingDelta: 'c' })
  assert.equal(batch.size, 2, '按消息 id 合并，不同 id 各一条')
  const drained = batch.drain()
  assert.deepEqual(
    drained.map((item) => [item.id, item.patch]),
    [
      ['m1', { textDelta: 'ab' }],
      ['m2', { thinkingDelta: 'c' }]
    ],
    'drain 给出合并后的补丁并保持首次出现顺序'
  )
  assert.equal(batch.size, 0, 'drain 之后清空')
  assert.deepEqual(batch.drain(), [], '空批次 drain 得到空数组')

  const owner = { sessionId: 'a', runId: 'r', generation: 1 }
  const scoped = new MessagePatchBatch()
  scoped.add('tail', { textDelta: 'A' }, owner)
  scoped.add('tail', { textDelta: 'B' }, { ...owner, sessionId: 'b' }, false)
  scoped.add('tail', { textDelta: 'C' }, { ...owner })
  scoped.add('tail', { textDelta: 'D' }, { ...owner, generation: 2 })
  scoped.add('tail', { textDelta: 'E' }, { ...owner, generation: 2, runId: 'other' })
  assert.deepEqual(scoped.drain().map(p => [p.patch.textDelta, !!p.background]), [
    ['B', true], ['AC', false], ['D', false], ['E', false]
  ], '交错增量按最后活动顺序归约，不跨实例、代次或投影身份')
  scoped.add('tail', { textDelta: 'old' }, owner)
  scoped.add('tail', { textDelta: 'pending' }, { ...owner, sessionId: 'pending:r' }, false)
  scoped.add('tail', { textDelta: 'new' }, owner)
  assert.deepEqual(scoped.drain().map(p => p.patch.textDelta), ['old', 'pending', 'new'], '不能越过临时身份迁移')
  scoped.add('tail', { textDelta: 'visible' }, owner)
  scoped.add('tail', { textDelta: 'hidden' }, owner, false)
  assert.equal(scoped.drain().length, 2, '投影状态发生变化时不合并')

  const lateFull = new MessagePatchBatch()
  lateFull.add('m9', { textDelta: '你' })
  lateFull.add('m9', { thinkingDelta: '想' })
  lateFull.add('m9', { text: '你好，世界！', thinking: '想好了', thinkingLive: false })
  assert.deepEqual(
    lateFull.drain(),
    [{ id: 'm9', patch: { text: '你好，世界！', thinking: '想好了', thinkingLive: false } }],
    '同一帧里增量先到、收尾全量后到，落地结果就是全量文本（不再把全量盖成「旧文本 + 增量」）'
  )

  let runs = 0
  const flush = createFrameFlush(() => {
    runs += 1
  })
  flush.schedule()
  flush.schedule()
  assert.equal(runs, 0, '同一帧内多次 schedule 不立即执行')
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(runs, 1, '一帧只 flush 一次')
  flush.schedule()
  flush.schedule()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(runs, 2, '下一次 schedule 重新计一次')
  flush.schedule()
  flush.cancel()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(runs, 2, 'cancel 之后不再 flush')

  const realRaf = globalThis.requestAnimationFrame
  const realCancel = globalThis.cancelAnimationFrame
  try {
    const frames = new Map()
    let nextFrame = 1
    globalThis.requestAnimationFrame = (fn) => {
      const id = nextFrame++
      frames.set(id, fn)
      return id
    }
    globalThis.cancelAnimationFrame = (id) => {
      frames.delete(id)
    }

    let hiddenRuns = 0
    const hidden = createFrameFlush(() => {
      hiddenRuns += 1
    })
    hidden.schedule()
    hidden.schedule()
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(hiddenRuns, 0, '兜底定时器到期前不提前刷新')
    await new Promise((resolve) => setTimeout(resolve, 220))
    assert.equal(hiddenRuns, 1, 'rAF 永不触发时 250ms 定时器兜底刷新一次')
    assert.equal(frames.size, 0, '定时器先刷新后取消挂起的 rAF')
    hidden.schedule()
    assert.equal(frames.size, 1, '刷新之后可以重新排程')
    hidden.cancel()
    assert.equal(frames.size, 0, 'cancel 同时取消 rAF')
    await new Promise((resolve) => setTimeout(resolve, 320))
    assert.equal(hiddenRuns, 1, 'cancel 同时取消兜底定时器')

    let frameRuns = 0
    const visible = createFrameFlush(() => {
      frameRuns += 1
    })
    visible.schedule()
    const [[, callback]] = [...frames]
    callback(0)
    assert.equal(frameRuns, 1, 'rAF 先到时立即刷新')
    await new Promise((resolve) => setTimeout(resolve, 320))
    assert.equal(frameRuns, 1, 'rAF 刷新后兜底定时器已取消，不重复刷新')
    assert.equal(frames.size, 0, '没有残留或额外排入的 rAF')

    let syncRuns = 0
    globalThis.requestAnimationFrame = (fn) => {
      fn(0)
      return 0
    }
    const immediate = createFrameFlush(() => {
      syncRuns += 1
    })
    immediate.schedule()
    assert.equal(syncRuns, 1, 'rAF 同步触发时刷新一次')
    await new Promise((resolve) => setTimeout(resolve, 320))
    assert.equal(syncRuns, 1, 'rAF 同步触发后不遗留兜底定时器')

    const queued = []
    let reentrantRuns = 0
    let flushHandle
    globalThis.requestAnimationFrame = (fn) => {
      if (queued.length === 0 && reentrantRuns === 0) {
        fn(0)
        return 0
      }
      queued.push(fn)
      return queued.length
    }
    const cancelled = []
    globalThis.cancelAnimationFrame = (id) => {
      cancelled.push(id)
    }
    flushHandle = createFrameFlush(() => {
      reentrantRuns += 1
      if (reentrantRuns === 1) flushHandle.schedule()
    })
    flushHandle.schedule()
    assert.equal(reentrantRuns, 1, '同步 rAF 的 drain 先跑一次')
    assert.equal(queued.length, 1, 'drain 内再次 schedule 排入新 rAF')
    flushHandle.schedule()
    assert.equal(queued.length, 1, '已排程时重复 schedule 不再排入')
    flushHandle.cancel()
    assert.deepEqual(cancelled, [1], 'cancel 取消的是 drain 内排入的新句柄，没有被外层覆盖丢失')
    await new Promise((resolve) => setTimeout(resolve, 320))
    assert.equal(reentrantRuns, 1, '重入排程的兜底定时器也一并取消')
  } finally {
    globalThis.requestAnimationFrame = realRaf
    globalThis.cancelAnimationFrame = realCancel
  }

  console.log('test-push-coalesce: 全部通过')
})

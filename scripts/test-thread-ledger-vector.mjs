import './lib/test-isolate.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 跨三端（桌面 / Web-PWA / Android Kotlin）统一的消息状态对账向量。
// 有意修改对账规则时运行：node scripts/test-thread-ledger-vector.mjs --update，并同步更新 Kotlin ThreadLedger。
const file = 'android/app/src/test/resources/ledger-vector.json'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/shared/thread-ledger'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const scenarios = [
    {
      name: 'stale-snapshot-preserves-newer-live-stream',
      liveWrites: [{ id: 'm1', at: 1 }, { id: 'm2', at: 5 }],
      tombstones: [],
      requestedAt: 3,
      previous: [
        { id: 'm1', role: 'user', text: 'hi' },
        { id: 'm2', role: 'assistant', text: 'streaming answer' }
      ],
      snapshot: [
        { id: 'm1', role: 'user', text: 'hi' }
      ]
    },
    {
      name: 'fresh-snapshot-removes-older-dropped-message',
      liveWrites: [{ id: 'm1', at: 1 }, { id: 'm2', at: 2 }],
      tombstones: [],
      requestedAt: 4,
      previous: [
        { id: 'm1', role: 'user', text: 'hi' },
        { id: 'm2', role: 'assistant', text: 'old draft' }
      ],
      snapshot: [
        { id: 'm1', role: 'user', text: 'hi' }
      ]
    },
    {
      name: 'tombstone-blocks-stale-resurrection',
      liveWrites: [{ id: 'm1', at: 1 }],
      tombstones: ['m2'],
      requestedAt: 2,
      previous: [{ id: 'm1', role: 'user', text: 'hi' }],
      snapshot: [
        { id: 'm1', role: 'user', text: 'hi' },
        { id: 'm2', role: 'assistant', text: 'deleted turn' }
      ]
    },
    {
      name: 'optimistic-client-id-keeps-stable-send-key',
      liveWrites: [{ id: 'opt-1', at: 2 }],
      tombstones: [],
      requestedAt: 1,
      previous: [{ id: 'opt-1', clientId: 'send-42', role: 'user', text: 'hello' }],
      snapshot: [{ id: 'srv-99', clientId: 'send-42', role: 'user', text: 'hello' }]
    },
    {
      name: 'branch-switch-replaces-same-slot-entry',
      liveWrites: [{ id: 'm2', at: 5 }],
      tombstones: [],
      requestedAt: 3,
      previous: [{ id: 'm2', entryId: 'branch-a', clientId: 'send-7', role: 'user', text: 'previous branch, longer' }],
      snapshot: [{ id: 'm2', entryId: 'branch-b', role: 'user', text: 'new' }]
    },
    {
      name: 'same-entry-keeps-newer-live-text',
      liveWrites: [{ id: 'm2', at: 5 }],
      tombstones: [],
      requestedAt: 3,
      previous: [{ id: 'm2', role: 'assistant', text: 'streaming answer' }],
      snapshot: [{ id: 'm2', entryId: 'branch-a', role: 'assistant', text: 'stream' }]
    }
  ]

  const cases = scenarios.map((sc) => {
    const ledger = new m.ThreadLedger()
    for (const w of sc.liveWrites) ledger.markLiveWrite(w.id, w.at)
    for (const id of sc.tombstones) ledger.markTombstone(id)
    const res = ledger.reconcileSnapshot(sc.previous, sc.snapshot, sc.requestedAt)
    return {
      ...sc,
      expectedIds: res.messages.map((item) => item.id),
      expectedSendKeys: res.messages.map((item) => m.sendKeyOf(item)),
      expectedTexts: res.messages.map((item) => item.text),
      expectedEntryIds: res.messages.map((item) => item.entryId ?? null),
      expectedBlockedRemovals: res.blockedRemovals
    }
  })

  ok(cases[0].expectedIds.join(',') === 'm1,m2' && cases[0].expectedBlockedRemovals === 1, '慢快照不冲掉晚于 requestedAt 的实时流消息')
  ok(cases[1].expectedIds.join(',') === 'm1' && cases[1].expectedBlockedRemovals === 0, '晚于写入的快照允许移除已删旧消息')
  ok(cases[2].expectedIds.join(',') === 'm1', '墓碑阻止陈旧快照复活已删消息')
  ok(cases[3].expectedIds.join(',') === 'srv-99' && cases[3].expectedSendKeys[0] === 'c:send-42', '乐观发送替换为正式消息时保持相同 SendKey')
  ok(cases[4].expectedTexts[0] === 'new' && cases[4].expectedSendKeys[0] === 'c:send-7', '切换分支后，同一位置换成新条目，旧消息再新再长也不保留')
  ok(cases[5].expectedTexts[0] === 'streaming answer' && cases[5].expectedEntryIds[0] === 'branch-a', '同一条消息保留较新的流式内容，并补上条目标识')
  ok(!m.isTurnCompletionEvent({ reason: 'reset' }) && !m.isTurnCompletionEvent({ reason: 'sync' }) && m.isTurnCompletionEvent({ reason: 'completed' }), 'reset/sync 事件不触发回合完成副作用')

  const stale = new m.ThreadLedger()
  stale.markLiveWrite('m1')
  const step = (status, output) => [{ id: 'm1', role: 'assistant', toolCalls: [{ id: 'c1', status, output }] }]
  const settled = stale.reconcileSnapshot(step('running', 'x'.repeat(20_000)), step('done', 'x'.repeat(4000)), stale.tick())
  ok(settled.messages[0].toolCalls[0].status === 'done', '断线前的旧内容再长，也不会盖住快照里已经结束的状态')

  const text = JSON.stringify({ version: 1, cases }, null, 2) + '\n'
  if (process.argv.includes('--update')) writeFileSync(file, text)
  ok(readFileSync(file, 'utf8').replaceAll('\r\n', '\n') === text, '安卓端 ledger-vector.json 与电脑端 ThreadLedger 一致')
})

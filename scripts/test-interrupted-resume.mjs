import './lib/test-isolate.mjs'
import { fileURLToPath } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

const rel = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url))

await runSuite(import.meta.url, async (ok, compile) => {
  const { endsInterrupted } = await compile(rel('src/shared/interrupted-turn.ts'))
  const { INTERRUPTED_RESUME_PROMPT, QUOTA_RESUME_PROMPT, isHostTextNotice, parseHostTextNotice } = await compile(rel('src/shared/host-notice-text.ts'))
  const { applyTurnTimings } = await compile(rel('src/main/turn-timing-store.ts'))
  const user = (id) => ({ id, role: 'user', text: 'q' })
  const reply = (id, terminalReason) => ({ id, role: 'assistant', text: 'a', ...(terminalReason ? { turnTiming: { logicalTurnId: id, startedAt: 1, endedAt: 2, elapsedMs: 1, terminalReason } } : {}) })

  ok(endsInterrupted([user('u1'), reply('a1', 'interrupted')]), '最后一轮被打断时可以继续')
  for (const reason of ['stopped', 'failed', 'completed', undefined]) ok(!endsInterrupted([user('u1'), reply('a1', reason)]), `最后一轮是 ${reason ?? '无记录'} 时不出现继续`)
  ok(!endsInterrupted([user('u1'), reply('a1', 'interrupted'), user('u2')]), '中断后又发过消息就不再出现')
  ok(!endsInterrupted([user('u1'), reply('a1', 'interrupted'), user('u2'), reply('a2', 'completed')]), '只看最后一轮，不翻旧账')
  ok(!endsInterrupted([]), '空会话不出现')

  const record = { v: 1, logicalTurnId: 'u1', startedAt: 1, endedAt: 2, elapsedMs: 1, terminalReason: 'completed', final: false, anchorId: 'u1', sourceIds: ['a1'] }
  const restored = applyTurnTimings([user('u1'), reply('a1'), reply('a2')], [record])
  ok(endsInterrupted(restored), '断电只留下未完成记录时，重启读回来能认出中断', JSON.stringify(restored.map((m) => m.turnTiming?.terminalReason)))
  ok(!endsInterrupted(applyTurnTimings([user('u1'), reply('a1'), reply('a2')], [{ ...record, final: true }])), '补写过完成记录的不算中断')

  ok(parseHostTextNotice(INTERRUPTED_RESUME_PROMPT)?.kind === 'interrupted-resume' && isHostTextNotice(INTERRUPTED_RESUME_PROMPT), '续跑消息在对话里显示成一行提示')
  ok(parseHostTextNotice(QUOTA_RESUME_PROMPT)?.kind === 'quota-resume', '不影响额度恢复的续跑')
  ok(/不重复已做的操作/.test(INTERRUPTED_RESUME_PROMPT) && /可能不完整或内容为空/.test(INTERRUPTED_RESUME_PROMPT), '续跑消息要求核对残缺文件、不重复操作')
})

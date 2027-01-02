import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { createCheckpointsSlice } = await compile('src/renderer/src/state/slices/checkpoints.ts')
  const waiting = new Map()
  globalThis.window = { yan: { checkpoints: { list: (view) => new Promise((resolve) => waiting.set(view.sessionId, [...(waiting.get(view.sessionId) ?? []), resolve])) } } }
  let state = {}
  const slice = createCheckpointsSlice({ get: () => state, set: (patch) => { state = { ...state, ...patch } } })
  state = { ...slice }
  const answer = (id, records) => waiting.get(id).shift()(records)
  const shown = () => state.checkpoints.map((record) => record.id).join()

  const first = slice.refreshCheckpoints({ sessionId: 'a' })
  const second = slice.refreshCheckpoints({ sessionId: 'b' })
  answer('b', [{ id: 'b1' }])
  await second
  answer('a', [{ id: 'a1' }])
  await first
  ok(shown() === 'b1', '连着切两个会话，先切的晚回来也不盖掉现在这个的存档', shown())

  const one = slice.refreshCheckpoints({ sessionId: 'b' })
  const two = slice.refreshCheckpoints({ sessionId: 'b' })
  answer('b', [{ id: 'b1' }, { id: 'b2' }])
  await one
  ok(shown() === 'b1,b2', '同一个会话连着问两次，先回来的照样用', shown())
  answer('b', [{ id: 'b1' }, { id: 'b2' }])
  await two
})

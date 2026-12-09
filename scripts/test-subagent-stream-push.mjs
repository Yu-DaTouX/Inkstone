import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const scratch = await mkdtemp(join(tmpdir(), 'inkstone-subagent-stream-'))
const envKeys = ['YAN_DATA_DIR', 'YAN_PI_DIR', 'YAN_SESSIONS_DIR']
const previous = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
for (const key of envKeys) process.env[key] = join(scratch, key)
let checks = 0
const ok = (value, label) => { assert.ok(value, label); checks++ }
const sleep = ms => new Promise(done => setTimeout(done, ms))
try {
  const modulePath = join(scratch, 'controller.mjs')
  await build({ entryPoints: ['src/main/subagents.ts'], outfile: modulePath, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const { SubagentController } = await import(pathToFileURL(resolve(modulePath)).href)
  const patchModule = join(scratch, 'subagent-patch.mjs')
  await build({ entryPoints: ['src/shared/subagent-patch.ts'], outfile: patchModule, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const { mergeSubagentTranscript } = await import(pathToFileURL(patchModule).href)
  const make = async (name, onChange, onPatch) => {
    let rpc
    const ctrl = new SubagentController({ cwd: scratch, archiveDir: join(scratch, name),
      prepare: async (rootCwd, id, isolation) => ({ isolation, rootCwd, cwd: rootCwd }), onChange,
      ...(onPatch ? { onPatch } : {}),
      createRpc: () => {
        const handlers = new Map()
        rpc = { running: false, on(event, fn) { handlers.set(event, fn); return rpc }, spawn() { rpc.running = true },
          async command(type) { return { success: true, ...(type === 'get_state' ? { data: {} } : {}) } },
          async close() { rpc.running = false }, emit(evt) { handlers.get('event')?.(evt) } }
        return rpc
      } })
    const started = await ctrl.start('Synthetic performance fixture', undefined, 'controlled-cwd')
    assert.ok(started.ok, started.error)
    return { ctrl, rpc, id: started.run.id }
  }
  const message = text => ({ role: 'assistant', content: [{ type: 'text', text }] })
  {
    const pushed = []
    const { ctrl, rpc, id } = await make('regression', run => pushed.push(JSON.parse(JSON.stringify(run))))
    ctrl.watch([id])
    try {
      rpc.emit({ type: 'message_start', message: message('') })
      const startCount = pushed.length
      for (let i = 1; i <= 40; i++) rpc.emit({ type: 'message_update', message: message(`更新${i}中文🖋️`) })
      ok(pushed.length === startCount, '突发流式更新不逐条推送')
      ok(ctrl.get(id).transcript.at(-1).text === '更新40中文🖋️', '主动读取即时获得最新权威文本')
      await sleep(55)
      ok(pushed.length === startCount + 1, '一次计时器合并整个突发')
      ok(pushed.at(-1).transcript.at(-1).text === '更新40中文🖋️', '合并快照中文和emoji完整')
      rpc.emit({ type: 'message_update', message: message('等待结束') })
      rpc.emit({ type: 'message_end', message: message('最终权威文本🖋️') })
      ok(pushed.at(-1).transcript.at(-1).text === '最终权威文本🖋️', '结束事件立即推送最终全文')
      const endCount = pushed.length
      await sleep(55)
      ok(pushed.length === endCount, '结束事件取消旧流式计时器')
      rpc.emit({ type: 'message_start', message: message('下一段') })
      rpc.emit({ type: 'message_update', message: message('下一段更新') })
      rpc.emit({ type: 'tool_execution_start', toolName: 'read' })
      ok(pushed.at(-1).toolCalls === 1 && pushed.at(-1).transcript.at(-1).text === '下一段更新', '工具开始即时推送且包含最新正文')
      rpc.emit({ type: 'message_update', message: message('停止前的最新文本') })
      await ctrl.stop(id)
      ok(pushed.at(-1).status === 'cancelled' && pushed.at(-1).transcript.at(-1).text === '停止前的最新文本', '停止即时收口并保留最后更新')
      const stopCount = pushed.length
      await sleep(55)
      ok(pushed.length === stopCount, '停止后无旧计时器重复推送')
      await ctrl.clearFinished()
      await sleep(55)
      ok(ctrl.get(id) === undefined && pushed.length === stopCount, '显式清除后不反弹')
    } finally { await ctrl.stopAll() }
  }
  {
    const full = []
    const patches = []
    const { ctrl, rpc, id } = await make(
      'delta',
      (run) => full.push(JSON.parse(JSON.stringify(run))),
      (payload) => patches.push(JSON.parse(JSON.stringify(payload)))
    )
    ctrl.watch([id])
    try {
      for (let i = 0; i < 60; i++) rpc.emit({ type: 'message_end', message: message('历史内容。'.repeat(400) + i) })
      rpc.emit({ type: 'message_start', message: message('') })
      await sleep(55)
      let merged = JSON.parse(JSON.stringify(ctrl.get(id).transcript))
      patches.length = 0
      full.length = 0
      let finalText = ''
      for (let n = 0; n < 40; n++) {
        finalText = '流式增量🖋️'.repeat(n + 1)
        rpc.emit({ type: 'message_update', message: message(finalText) })
        await sleep(20)
      }
      rpc.emit({ type: 'message_end', message: message(finalText) })
      for (const patch of patches) merged = mergeSubagentTranscript(merged, patch)
      ok(patches.length > 10, '流式期间确实走增量推送')
      ok(patches.filter((p) => p.textFrom !== undefined).length >= patches.length - 2, '同一条消息继续流式时只推新增文字')
      ok(patches.every((p) => p.textFrom === undefined || p.run.transcript[0].text.length <= '流式增量🖋️'.length * 3), '文字增量只含新增部分')
      ok(JSON.stringify(merged) === JSON.stringify(ctrl.get(id).transcript), '增量拼接后与权威转录一致')
      ok(patches.every((p) => p.run.transcript.length <= 2), '每次增量只带变化的那一两条')
      const patchBytes = patches.reduce((n, p) => n + Buffer.byteLength(JSON.stringify(p)), 0)
      const fullBytes = full.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r)), 0)
      ok(patchBytes * 5 < fullBytes, `增量字节远小于整条（${patchBytes} vs ${fullBytes}）`)
    } finally { await ctrl.stopAll() }
  }
  {
    const patches = []
    const { ctrl, rpc, id } = await make('background', () => {}, (payload) => patches.push(JSON.parse(JSON.stringify(payload))))
    try {
      rpc.emit({ type: 'message_end', message: message('第一段') })
      rpc.emit({ type: 'message_start', message: message('') })
      let base = JSON.parse(JSON.stringify(ctrl.get(id).transcript))
      const started = Date.now()
      let text = ''
      while (Date.now() - started < 600) {
        text += '后台'
        rpc.emit({ type: 'message_update', message: message(text) })
        await sleep(20)
      }
      ok(patches.length >= 1 && patches.length <= 4, `没打开记录面板的子代理降频推送（600ms 内 ${patches.length} 次）`)
      text += '打开面板'
      rpc.emit({ type: 'message_update', message: message(text) })
      const before = patches.length
      ctrl.watch([id])
      ok(patches.length === before + 1, '打开记录面板时立即补推积压的增量')
      text += '继续'
      rpc.emit({ type: 'message_update', message: message(text) })
      await sleep(55)
      ok(patches.length === before + 2, '打开记录面板后恢复 33ms 推送')
      for (const patch of patches) base = mergeSubagentTranscript(base, patch)
      ok(base.at(-1).text === text, '降频与恢复期间拼接结果与权威文本一致')
      ok(mergeSubagentTranscript([{ id: 'x', role: 'assistant', text: '短' }], { transcriptFrom: 0, textFrom: 5, run: { transcript: [{ id: 'x', role: 'assistant', text: '尾' }] } }) === null, '基线对不上时拒绝拼接')
    } finally { await ctrl.stopAll() }
  }
  console.log(`subagent-stream-push: ${checks} checks passed`)
} finally {
  for (const key of envKeys) {
    if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]
  }
  await rm(scratch, { recursive: true, force: true })
}

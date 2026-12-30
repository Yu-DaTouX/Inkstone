import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  // test-tool-image-previews
  {
    const { collectToolImagePreviews, summarizeToolImagePreviews } = await compile('src/renderer/src/features/session/tool-image-previews.ts')
    const image = (data) => ({ mimeType: 'image/png', data })
    const call = (id, images) => ({ id, name: 'read', args: { path: id + '.png' }, status: 'ok', images })
    const calls = [call('one', [image('a'), image('b')]), call('two', [image('c'), image('d')])]
    const previews = collectToolImagePreviews(calls)
    ok(previews.length === 3, '汇总工具条最多三张')
    ok(previews.map((preview) => preview.image.data).join() === 'a,b,c', '按读取顺序选择图片')
    ok(previews[2].call === calls[1] && previews[2].index === 0, '图片保留具体所属调用和序号')
    const summary = summarizeToolImagePreviews(calls)
    ok(summary.shown.length === 3 && summary.all.length === 4 && summary.overflow === 1, '超出 3 张时保留完整画廊并返回 +1 溢出数', summary)
    const dupSummary = summarizeToolImagePreviews([call('one', [image('a'), image('b'), image('b')]), call('two', [image('c'), image('a')])])
    ok(dupSummary.shown.length === 3 && dupSummary.overflow === 0, '重复图去重后不虚增溢出计数', dupSummary)
    ok(collectToolImagePreviews(calls, Infinity).length === 4, '具体工具行不裁掉同次调用的其他图片')
    ok(collectToolImagePreviews([call('empty'), call('invalid', [{ mimeType: 'image/png', data: '' }])]).length === 0, '无图片工具和空记录不生成占位')
    ok(collectToolImagePreviews([call('duplicate', [image('a'), image('a')])]).length === 1, '同图重复回传只在汇总条预览一次')
    const linked = { mimeType: 'image/png', data: '', url: 'file:///E:/fixture/image.png' }
    ok(collectToolImagePreviews([call('file', [linked])])[0].image === linked, '兼容本地文件URL图片，不要求内嵌数据')
    ok(collectToolImagePreviews(calls, 0).length === 0, '零上限不返回图片')
    ok(summarizeToolImagePreviews(calls, 0).overflow === 4, '零上限时溢出计数等于去重后总数')
  }
  // test-tool-push-slim
  {
    const { reduceSessionRuntime } = await compile('src/renderer/src/state/session-runtime.ts')
    const runtime = { sessionId: 's', runId: 'r1', projectId: 'p', generation: 1 }
    const call = { id: 'c1', name: 'bash', args: { command: 'npm test' }, status: 'running', output: 'a' }
    let map = reduceSessionRuntime({}, runtime, { ch: 'sync', payload: [{ id: 'm1', role: 'assistant', text: '', toolCalls: [call] }] })
    map = reduceSessionRuntime(map, runtime, { ch: 'tool', payload: { msgId: 'm1', call: { id: 'c1', name: 'bash', status: 'running' }, outputDelta: 'b', sameArgs: true } })
    const merged = map.s.messages[0].toolCalls[0]
    ok(merged.output === 'ab' && merged.args?.command === 'npm test', '\u53c2\u6570\u672a\u53d8\u7684\u7cbe\u7b80\u8865\u4e01\u4fdd\u7559\u539f\u53c2\u6570\u5e76\u8ffd\u52a0\u8f93\u51fa', JSON.stringify(merged))
    const before = map.s.messages
    map = reduceSessionRuntime(map, runtime, { ch: 'tool', payload: { msgId: 'm1', call: { id: 'c2', name: 'bash', status: 'running' }, outputDelta: 'x', sameArgs: true } })
    ok(map.s.messages === before, '\u627e\u4e0d\u5230\u5bf9\u5e94\u5de5\u5177\u65f6\u4e22\u5f03\u7cbe\u7b80\u8865\u4e01\uff0c\u4e0d\u751f\u6210\u7f3a\u53c2\u6570\u7684\u5de5\u5177')
    map = reduceSessionRuntime(map, runtime, { ch: 'tool', payload: { msgId: 'm1', call: { id: 'c3', name: 'bash', args: { command: 'ls' }, status: 'running' }, outputDelta: 'y' } })
    ok(map.s.messages[0].toolCalls.some((item) => item.id === 'c3' && item.output === 'y'), '\u5b8c\u6574\u8865\u4e01\u4ecd\u53ef\u65b0\u5efa\u5de5\u5177')
  }
})

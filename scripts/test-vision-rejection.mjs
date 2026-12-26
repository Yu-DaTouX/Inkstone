import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `export * from './src/shared/vision-rejection'; export { stripRejectedImages } from './resources/pi-extensions/vision-rejection.mjs'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  ok(m.isVisionRejectionError('HTTP 400: model does not support image input'), '识别英文 does not support image')
  ok(m.isVisionRejectionError('Unsupported media type: image/png'), '识别 unsupported media type')
  ok(m.isVisionRejectionError('该模型不支持图片输入'), '识别中文不支持图片')
  ok(!m.isVisionRejectionError('Rate limit exceeded, retry after 10s'), '普通限流错误不误判为拒收图片')
  ok(!m.isVisionRejectionError('Context length exceeded'), '上下文超长不误判为拒收图片')

  const mem = new m.VisionRejectionMemory()
  ok(!mem.has('s1', 'ollama', 'qwen2.5:7b'), '初始未记住拒收')
  mem.remember('s1', 'Ollama', 'Qwen2.5:7B')
  ok(mem.has('s1', 'ollama', 'qwen2.5:7b'), '大小写无关命中已记住的 provider:model')
  ok(!mem.has('s1', 'ollama', 'llava:13b'), '同 provider 下其他模型不受影响')
  ok(!mem.has('s2', 'ollama', 'qwen2.5:7b'), '别的会话照常尝试发送图片')

  const model = { provider: 'p', id: 'one' }
  const photo = (id) => ({ role: 'user', content: [{ type: 'text', text: id }, { type: 'image', data: id, mimeType: 'image/png' }] })
  const refused = { role: 'assistant', content: [], stopReason: 'error', provider: 'p', model: 'one', errorMessage: '400 model does not support image input' }
  const history = [photo('old'), refused, { role: 'user', content: 'old' }, photo('new')]
  const kept = (list) => list.flatMap((msg) => Array.isArray(msg.content) ? msg.content : []).filter((part) => part.type === 'image').map((part) => part.data).join()
  ok(kept(m.stripRejectedImages(history, model)) === 'new' && kept(history) === 'old,new', '只摘掉拒收之前的图片，不改原历史，之后新发的照常带上')
  ok(m.stripRejectedImages(history, { provider: 'p', id: 'two' }) === null, '换模型后原图还在')
  ok(m.stripRejectedImages([photo('a'), { ...refused, errorMessage: 'rate limit' }], model) === null, '别的错误不动图片')
})

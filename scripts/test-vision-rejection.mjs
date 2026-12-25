import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `export * from './src/shared/vision-rejection'`,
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
  ok(!mem.has('ollama', 'qwen2.5:7b'), '初始未记住拒收')
  mem.remember('Ollama', 'Qwen2.5:7B')
  ok(mem.has('ollama', 'qwen2.5:7b'), '大小写无关命中已记住的 provider:model')
  ok(!mem.has('ollama', 'llava:13b'), '同 provider 下其他模型不受影响')
  ok(mem.forgetProvider('ollama') === 1, '按 provider 清除记忆生效')
  ok(!mem.has('ollama', 'qwen2.5:7b'), '清除后可重新尝试发送图片')
})

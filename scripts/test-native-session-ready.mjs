import './lib/test-isolate.mjs'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

export async function runNativeSessionReadyTests(ok) {
  const compiled = await build({
    entryPoints: [fileURLToPath(new URL('../src/main/native-session-runtime.ts', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false
  })
  const runtime = await import(
    `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`
  )

  const transport = { command: async () => ({ success: true, data: {} }) }
  const settle = (promise) =>
    promise.then(
      () => ({ ok: true }),
      (error) => ({ ok: false, code: error?.code, message: String(error?.message ?? error) })
    )

  {
    const bridge = new runtime.NativeSessionRuntime(transport, 5_000)
    const result = await settle(bridge.whenReady())
    ok(result.ok === true, '原生 RPC 运行时初始化即就绪', JSON.stringify(result))
    ok(bridge.isReady === true && bridge.bridgeCapabilities.includes('trust_read'), '默认暴露全部原生会话能力')
  }

  {
    const bridge = new runtime.NativeSessionRuntime(transport, 5_000)
    bridge.dispose('pi 进程已退出')
    const result = await settle(bridge.whenReady())
    ok(result.ok === false && result.code === 'rpc_failed', 'dispose 让 whenReady 以 rpc_failed 失败', JSON.stringify(result))
    ok(result.message.includes('pi 进程已退出'), 'dispose 的原因进到错误信息里', result.message)
    ok(!bridge.isReady && bridge.bridgeCapabilities.length === 0, 'dispose 后清空就绪状态与能力')
  }

  {
    let release
    const bridge = new runtime.NativeSessionRuntime({
      command: async () => new Promise((resolve) => { release = resolve })
    }, 5_000)
    const pending = settle(bridge.getScopedModels())
    bridge.dispose('process retired')
    const disposed = await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve(null), 50))])
    release?.({ success: true, data: { scoped: [] } })
    ok(disposed?.code === 'rpc_failed' && disposed.message === 'process retired', 'RPC 未返回时关闭会立即拒绝挂起的原生命令')
  }
}

export default runNativeSessionReadyTests

if (import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  let passed = 0
  let failed = 0
  await runNativeSessionReadyTests((cond, name, extra) => {
    if (cond) passed++
    else {
      failed++
      console.error(`✗ ${name}${extra !== undefined ? ` — ${extra}` : ''}`)
    }
  })
  console.log(failed ? `✗ 原生会话运行时就绪：${failed} 失败，${passed} 通过` : `✓ 原生会话运行时就绪：${passed} 项通过`)
  process.exit(failed ? 1 : 0)
}

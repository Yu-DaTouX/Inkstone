import './lib/test-isolate.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const m = await importTestBundle({
    stdin: {
      contents: `
        export * from './src/shared/run-trace'
        export * from './src/shared/pi-start-failure'
        export * from './src/main/run-trace-store'
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  const fixed = new Date('2026-12-25T12:34:56.789Z')
  const span = new m.RunTraceSpan('rt_abcd1234', fixed)
  ok(span.visit('boot', '✓') === true, '封闭词表内的合法地点允许写入')
  ok(span.visit('C:\\Users\\secret\\file.ts', '✓') === false, '词表外的任意路径 fail-closed 丢弃')
  ok(span.visit('turn', '✓') === true, '允许记录 turn')
  ok(span.visit('tool', '!') === true, '允许记录 tool 失败')
  // 同地点重试成功也不得把 ! 升回 ✓（只降不升）
  ok(span.visit('tool', '✓') === true, '同地点二次写入合并')
  const rec = span.finish('✓')
  ok(rec.outcome === '!', '链上存在 ! 时最终结果诚实降级为 !')
  const line = m.formatRunTrace(rec)
  ok(line === '2026-12-25T12:34Z  rt_abcd1234  boot>turn>tool! !', `足迹格式精确到分钟且无隐私内容: ${line}`)

  const unknownSpan = new m.RunTraceSpan('rt_11223344', fixed)
  unknownSpan.visit('boot', '✓')
  unknownSpan.visit('pi-rpc', '?')
  ok(unknownSpan.finish('✓').outcome === '?', '存在未知回执 ? 时不虚报 ✓')

  const failMsg = m.piStartFailureText({ running: true, stderr: [] })
  ok(failMsg.includes('boot>pi-spawn>pi-rpc? !'), `启动超时文案包含脱敏足迹: ${failMsg}`)

  const dir = mkdtempSync(join(tmpdir(), 'inkstone-trace-'))
  try {
    m.recordQuickTrace([['boot', '✓'], ['proxy', '?'], ['pi-rpc', '✓']], '✓', fixed, dir)
    const lines = m.recentRunTraceLines(5, dir)
    ok(lines.some((item) => item.includes('boot>proxy?>pi-rpc ?')), '持久化与读取脱敏运行足迹正常')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

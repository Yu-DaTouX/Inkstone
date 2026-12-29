import './lib/test-isolate.mjs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { createMainStallMonitor } = await compile('src/main/event-loop-stall.ts')
  const { decodeProcessOutput, warmSystemOemCodePage } = await compile('src/main/mcp/stderr-decode.ts')

  const dir = await mkdtemp(join(tmpdir(), 'inkstone-stall-'))
  try {
    const seen = []
    const monitor = createMainStallMonitor({
      warnMs: 60,
      severeMs: 100,
      checkIntervalMs: 40,
      logDir: dir,
      onStall: (rec) => seen.push(rec)
    })
    try {
      // 无阻塞采样不应误报
      ok(monitor.sampleNow() === null, '无阻塞时不触发停顿记录')

      // 制造一次同步阻塞（约 160ms）
      monitor.setPhase('ready')
      const end = performance.now() + 160
      while (performance.now() < end) {
        // busy spin
      }
      await new Promise((r) => setTimeout(r, 60))
      if (seen.length === 0) monitor.sampleNow()

      ok(seen.length >= 1, '检测到主进程同步停顿并记录', JSON.stringify(seen))
      const rec = seen[0]
      ok(rec.phase === 'ready' && rec.lagMs >= 80 && rec.severe === true, '记录包含阶段、停顿耗时与严重级别标记', JSON.stringify(rec))
      ok(monitor.recent().length >= 1, 'recent() 保留内存环形记录')

      const spin = (ms) => { const until = performance.now() + ms; while (performance.now() < until) { /* busy spin */ } }
      const counted = seen.length
      monitor.suspend()
      spin(160)
      monitor.resume()
      await new Promise((r) => setTimeout(r, 120))
      ok(seen.length === counted, '睡眠到唤醒之间的时间不算停顿', JSON.stringify(seen.slice(counted)))
      monitor.suspend()
      spin(160)
      await new Promise((r) => setTimeout(r, 60))
      monitor.resume()
      await new Promise((r) => setTimeout(r, 60))
      ok(seen.length === counted, '定时器先于唤醒事件触发也不误报', JSON.stringify(seen.slice(counted)))
      const wallNow = Date.now
      try {
        Date.now = () => wallNow() - 60_000
        spin(160)
        monitor.sampleNow()
        ok(seen.at(-1).uptimeMs > rec.uptimeMs, '系统时间回拨不应使运行时长倒退')
      } finally {
        Date.now = wallNow
      }
      await new Promise((r) => setTimeout(r, 60))
      ok(seen.length > counted, '唤醒之后的真实停顿照常记录')

      // 等异步落盘完成
      await new Promise((r) => setTimeout(r, 80))
      const raw = await readFile(join(dir, 'main-stalls.jsonl'), 'utf8')
      const parsed = JSON.parse(raw.trim().split('\n')[0])
      ok(parsed.phase === 'ready' && parsed.lagMs >= 80 && parsed.rssMb > 0, '停顿记录持久化到 main-stalls.jsonl', raw.trim())
    } finally {
      monitor.stop()
    }
    ok(monitor.sampleNow() === null, 'stop() 后不再采样')

    // 验证异步预热 OEM 代码页不报错且解码正常
    await warmSystemOemCodePage()
    ok(decodeProcessOutput(Buffer.from('hello utf8', 'utf8')) === 'hello utf8', 'UTF-8 输出正常解码')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

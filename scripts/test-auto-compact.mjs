import { runSuite } from './lib/test-suite.mjs'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { selectedPiRuntime } from './lib/pi-runtime-location.mjs'

function startRpc(cli, cwd, env) {
  const child = spawn(process.execPath, [cli, '--mode', 'rpc', '--no-extensions', '--no-skills', '--no-prompt-templates'], {
    cwd,
    env,
    windowsHide: true
  })
  let buf = ''
  let seq = 0
  const pending = new Map()
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buf += chunk
    let at
    while ((at = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, at).replace(/\r$/, '')
      buf = buf.slice(at + 1)
      if (!line.trim()) continue
      let frame
      try { frame = JSON.parse(line) } catch { continue }
      if (frame.type === 'response' && pending.has(frame.id)) {
        pending.get(frame.id)(frame)
        pending.delete(frame.id)
      }
    }
  })
  const send = (type, payload = {}) => new Promise((done, fail) => {
    const id = `ac-${++seq}`
    const timer = setTimeout(() => { pending.delete(id); fail(new Error(`${type} timed out`)) }, 30000)
    pending.set(id, (frame) => { clearTimeout(timer); done(frame) })
    child.stdin.write(`${JSON.stringify({ id, type, ...payload })}\n`)
  })
  const stop = async () => {
    child.kill()
    await new Promise((done) => setTimeout(done, 150))
  }
  return { send, stop }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const limits = await compile('src/shared/context-limits.ts')
  ok(JSON.stringify([...limits.AUTO_COMPACT_STEPS]) === JSON.stringify([100_000, 250_000, 300_000, 400_000, 600_000, 800_000]), '首次设置向导快捷选项未变')
  ok(limits.normalizeAutoCompactTokens(limits.DEFAULT_AUTO_COMPACT_TOKENS) === undefined && limits.normalizeAutoCompactTokens(250_000) === 250_000, '缺省值不写入设置，显式 250k 保留')
  const nativeLine = await compile('src/main/native-compaction-line.ts')

  ok(limits.autoCompactAt(200_000, 272_000) === 200_000, '阈值：272K 窗口按设置值压缩（200K）')
  ok(limits.autoCompactAt(200_000, 128_000) === 115_200, '阈值：小窗口按 0.9 比例提前')
  ok(limits.autoCompactAt(200_000, 1_050_000) === 200_000, '阈值：1M 窗口按上限值 200K 压缩')
  ok(limits.autoCompactAt(250_000, 272_000) === 244_800 && limits.autoCompactAt(800_000, 272_000) === 244_800, '阈值：272K 窗口高于 0.9 的挡位均收敛在 244.8K')
  ok(limits.DEFAULT_AUTO_COMPACT_TOKENS === 400_000, '默认值保持 400K')

  const cleaned = nativeLine.clearOwnedLines(
    {
      compaction: {
        enabled: true,
        modelOverrides: {
          'openai/gpt-6': { reserveTokens: 600_000 },
          'anthropic/claude': { reserveTokens: 99_999, keepRecentTokens: 12_000 }
        }
      }
    },
    { 'openai/gpt-6': 600_000, 'anthropic/claude': 10_000 }
  )
  ok(cleaned && !cleaned.settings.compaction?.modelOverrides?.['openai/gpt-6'], '清理旧压缩线：移除 Inkstone 曾写入的 reserveTokens')
  ok(cleaned?.settings.compaction?.modelOverrides?.['anthropic/claude']?.reserveTokens === 99_999, '清理旧压缩线：保留用户手动修改的 modelOverrides')

  const cli = join(selectedPiRuntime(resolve('resources/pi-runtime')), 'dist', 'bundle', 'cli.js')
  const root = mkdtempSync(join(tmpdir(), 'yan-native-compact-rpc-'))
  const piDir = join(root, 'pi')
  const cwd = join(root, 'cwd')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(piDir, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  writeFileSync(join(piDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true } }))

  const rpc = startRpc(cli, cwd, {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    PI_CODING_AGENT_DIR: piDir,
    PI_OFFLINE: '1',
    PI_COMPACTION_STRATEGY: 'fast',
    PI_COMPACTION_MAX_TOKENS: '400000',
    PI_COMPACTION_WINDOW_RATIO: '0.9'
  })
  try {
    const initial = await rpc.send('get_runtime_config')
    ok(initial.success === true && initial.data?.compaction?.effective?.strategy === 'fast', '内置 pi 从环境变量识别 fast 压缩策略')
    ok(initial.data?.compaction?.effective?.maxTokens === 400_000 && initial.data?.compaction?.effective?.windowRatio === 0.9, '内置 pi 从环境变量加载压缩上限与比例')

    const updated = await rpc.send('set_runtime_config', { compaction: { maxTokens: 100_000 } })
    ok(updated.success === true && updated.data?.compaction?.effective?.maxTokens === 100_000, 'set_runtime_config 热更新压缩上限生效')

    const newSess = await rpc.send('new_session')
    ok(newSess.success === true, 'new_session 成功')
    const afterNew = await rpc.send('get_runtime_config')
    ok(afterNew.success === true && afterNew.data?.compaction?.effective?.maxTokens === 100_000 && afterNew.data?.compaction?.effective?.strategy === 'fast', '新建会话后仍保持热更新的运行时压缩配置')

    const disk = JSON.parse(readFileSync(join(piDir, 'settings.json'), 'utf8'))
    ok(!disk.compaction?.modelOverrides && disk.compaction?.maxTokens === undefined, '热更新压缩上限不污染用户 settings.json')
    ok(!existsSync(join(piDir, 'compaction-lines.json')), '不生成多余磁盘配置')
  } finally {
    await rpc.stop()
    rmSync(root, { recursive: true, force: true })
  }
})

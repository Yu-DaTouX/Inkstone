import './lib/test-isolate.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const mod = await compile('src/main/win-sys.ts', { packages: 'external' })

  const cands = mod.winSysAddonCandidates('C:\\app\\resources', 'C:\\app\\out\\main', 'C:\\repo')
  ok(cands.length === 3 && cands[0].includes('win-sys.node'), '候选路径覆盖打包、开发与工作目录')

  if (process.platform !== 'win32') {
    ok(mod.loadWinSysAddon() === null, '非 Windows 平台不加载 win-sys 原生模块')
    return
  }

  const addon = mod.loadWinSysAddon()
  ok(addon !== null, 'Windows 下成功加载 win-sys.node 原生模块')
  if (!addon) return

  const before = Date.now()
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)', '--', '--win-sys-marker=砚测试'], {
    windowsHide: true,
    stdio: 'ignore'
  })
  const server = createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((r) => setTimeout(r, 120))

  try {
    const procs = addon.listProcesses(true, 4000)
    const selfRow = procs.find((r) => r.pid === process.pid)
    const childRow = procs.find((r) => r.pid === child.pid)
    ok(Boolean(selfRow && selfRow.ppid === process.ppid && /node/i.test(selfRow.name ?? '') && selfRow.created > 0), '原生进程查询包含自身进程及创建时间与名称')
    ok(
      Boolean(
        childRow &&
          childRow.ppid === process.pid &&
          childRow.created >= before - 2000 &&
          childRow.commandLine?.includes('--win-sys-marker=砚测试')
      ),
      '原生进程查询准确返回子进程 ppid、创建时间与 Unicode 命令行'
    )

    const fast = addon.listProcesses(false)
    ok(fast.some((r) => r.pid === process.pid && r.commandLine === undefined), '不含命令行模式不返回 commandLine')

    const listeners = addon.listTcpListeners()
    ok(
      listeners.some((l) => l.host === '127.0.0.1' && l.port === port && l.pid === process.pid),
      `原生 TCP 监听查询能查到本进程监听端口 ${port}`
    )

    const dir = mkdtempSync(join(tmpdir(), 'inkstone-walk-'))
    try {
      mkdirSync(join(dir, 'sub'), { recursive: true })
      mkdirSync(join(dir, 'node_modules'), { recursive: true })
      const textBody = 'hello 砚 world\nline2\n'
      const longBody = 'a'.repeat(55) + 'b'.repeat(65)
      const binBody = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])
      writeFileSync(join(dir, 'a.txt'), textBody)
      writeFileSync(join(dir, 'sub', 'long.txt'), longBody)
      writeFileSync(join(dir, 'bin.dat'), binBody)
      writeFileSync(join(dir, 'node_modules', 'skip.js'), 'ignored')
      const walked = addon.walkSnapshot(dir, true)
      const map = new Map(walked.files.map((f) => [f.key, f]))
      const sha16 = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 16)
      ok(!map.has('node_modules/skip.js'), 'walkSnapshot 跳过 node_modules')
      ok(map.get('a.txt')?.hash === sha16(Buffer.from(textBody)) && map.get('a.txt')?.content === textBody, 'walkSnapshot 文本哈希与内容与 Node SHA-256 一致')
      ok(map.get('sub/long.txt')?.hash === sha16(Buffer.from(longBody)), 'walkSnapshot 多块 SHA-256 边界一致')
      ok(map.get('bin.dat')?.hash === sha16(binBody) && map.get('bin.dat')?.content === undefined, 'walkSnapshot 二进制文件留哈希不存正文')
      // 固定在 FILETIME 转成双精度数会丢掉最后一位的时刻。
      const sample = join(dir, 'a.txt')
      const setTime = (file) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '[IO.File]::SetLastWriteTimeUtc($env:TEST_FILE, [DateTime]::FromFileTimeUtc(134430154296283319L))'
      ], { env: { ...process.env, TEST_FILE: file }, windowsHide: true })
      setTime(sample)
      const metaOnly = addon.walkSnapshot(dir, false)
      const fixed = metaOnly.files.find((f) => f.key === 'a.txt')
      ok(fixed?.mtimeMs === statSync(sample).mtimeMs, 'NTFS 时间保留 100 纳秒尾数，与 Node 回退一致', JSON.stringify([fixed?.mtimeMs, statSync(sample).mtimeMs]))
      const held = openSync(join(dir, 'a.txt'), 'a')
      try {
        writeSync(held, 'x'.repeat(500))
        const live = addon.walkSnapshot(dir, false).files.find((f) => f.key === 'a.txt')
        const real = statSync(join(dir, 'a.txt'))
        ok(live?.size === real.size && live?.mtimeMs === real.mtimeMs, 'walkSnapshot 能看到句柄未关闭的写入', JSON.stringify(live))
      } finally {
        closeSync(held)
      }
      const { captureTree, diffTrees } = await compile('src/main/snapshots.ts')
      const deep = join(dir, '多语言🚀'.repeat(19), '深层文件夹'.repeat(22))
      mkdirSync(deep, { recursive: true })
      const large = join(deep, '未哈希.txt')
      writeFileSync(large, Buffer.alloc(270000))
      setTime(large)
      const before = await captureTree(dir)
      const missing = join(dir, '已删除')
      const absent = await captureTree(missing)
      process.env.YAN_DISABLE_WIN_SYS = '1'
      try {
        const after = await captureTree(dir)
        ok(before.mode === 'walk' && after.mode === 'walk' && large.length > 260 && [...after.files.keys()].some(key => key.endsWith('未哈希.txt')) && !diffTrees(before, after).length, '禁用原生模块后，中文超长路径的大文件不误报修改')
        const fallback = await captureTree(missing)
        ok(absent.unreadable && fallback.unreadable && absent.unreadableDirs === fallback.unreadableDirs, '扫描前目录消失，原生与回退都标为不可读')
      } finally {
        delete process.env.YAN_DISABLE_WIN_SYS
      }
      ok(metaOnly.files.length === 3 && metaOnly.files.every((f) => f.hash === undefined && f.content === undefined), 'walkSnapshot(false) 仅返回元数据')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  } finally {
    try { child.kill() } catch {}
    await new Promise((resolve) => server.close(resolve))
  }
})

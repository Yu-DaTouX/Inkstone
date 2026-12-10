import './lib/test-isolate.mjs'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const dir = join(process.env.YAN_DATA_DIR, 'logs')
  const today = new Date().toISOString().slice(0, 10)
  const file = join(dir, `inkstone-${today}.log`)
  const read = () => (existsSync(file) ? readFileSync(file, 'utf8') : '')

  const log = await compile('src/main/app-log.ts')
  ok(log.appLogDir() === dir, '显式 YAN_* 隔离运行时日志留在隔离数据目录', log.appLogDir())
  ok(log.appLogDir({ YAN_LOG_DIR: 'D:\\custom-logs' }) === 'D:\\custom-logs', 'YAN_LOG_DIR 优先')
  ok(log.appLogDir({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }) === join('C:\\Users\\u\\AppData\\Roaming', 'yan-desktop', 'logs'), '安装版默认放在 %APPDATA%\\yan-desktop\\logs，不在会被迁移搬动的 yan 目录里')
  ok(log.appLogFile().endsWith(`inkstone-${today}.log`), '按 UTC 日期分文件')

  mkdirSync(dir, { recursive: true })
  const old = join(dir, 'inkstone-2000-01-01.log')
  const keep = join(dir, `inkstone-${new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)}.log`)
  const foreign = join(dir, 'main-2000-01-01.log')
  for (const path of [old, keep, foreign]) writeFileSync(path, 'x\n')

  log.appLog('info', 'test', 'hello world')
  ok(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z \d+ INFO  \[test\] hello world\n$/.test(read()), '行格式：时间 pid 级别 [来源] 内容', read())
  ok(!existsSync(old) && existsSync(keep) && existsSync(foreign), '首次写入时清掉 14 天前的日志，近期的和不认识的文件不动', readdirSync(dir).join(','))

  log.appLog('error', 'test', 'key sk-live-abcdef1234567890 Authorization: Bearer abcdefghijkl url https://x.test/?api_key=SECRET123&a=1')
  const secret = read().split('\n').at(-2)
  ok(!/abcdef1234567890|abcdefghijkl|SECRET123/.test(secret) && secret.includes('ERROR [test]'), '密钥、Bearer、URL 参数被遮掉', secret)

  log.appLog('error', 'test', `YAN_REMOTE_TOKEN=fixtureToken123 {"OPENAI_API_KEY":"fixture key 123"} AWS_SECRET_ACCESS_KEY='fixtureSecret123' RETRY_LIMIT=3`)
  const prefixed = read().split('\n').at(-2)
  ok(!/fixture/i.test(prefixed) && prefixed.endsWith('YAN_REMOTE_TOKEN=[redacted] {"OPENAI_API_KEY":[redacted]} AWS_SECRET_ACCESS_KEY=[redacted] RETRY_LIMIT=3'), '带前缀的环境变量和结构化凭据不落盘，普通配置仍保留', prefixed)

  log.appLog('error', 'test', 'first\nsecond\r\nthird')
  ok(read().includes('[test] first\n    second\n    third\n'), '多行内容续行缩进，每条仍以时间戳开头')

  for (let i = 0; i < 5; i++) log.appLog('warn', 'loop', 'same thing')
  log.appLog('info', 'test', 'after loop')
  const text = read()
  ok((text.match(/same thing/g) ?? []).length === 1 && text.includes('previous entry repeated 4 more times'), '5 秒内连续重复的条目合并计数', text)

  const err = Object.assign(new Error("EPERM: operation not permitted, rename 'a' -> 'b'"), { code: 'EPERM', syscall: 'rename', path: 'C:\\a', dest: 'C:\\b' })
  const detail = log.errorDetail(err)
  ok(detail.includes('code=EPERM') && detail.includes('syscall=rename') && detail.includes('path=C:\\a') && detail.includes('dest=C:\\b') && /\n\s+at /.test(detail), 'errorDetail 带 code/syscall/path/dest 与堆栈', detail)
  ok(log.errorDetail(new Error('outer', { cause: new Error('inner') })).includes('cause: inner'), 'errorDetail 展开 cause')

  const stderr = console.error
  const echoed = []
  console.error = (...args) => echoed.push(args.join(' '))
  try {
    log.captureConsoleToAppLog()
    console.error('boom', new Error('kaput'))
    log.consoleOnly('error', 'echo only')
  } finally {
    console.error = stderr
  }
  ok(read().includes('ERROR [console] boom kaput') && echoed.length === 2, 'console.error 照常输出并写进日志')
  ok(!read().includes('echo only'), 'consoleOnly 只输出不落盘')

  const mainLog = await compile('src/main/main-log.ts')
  mainLog.logMainEvent('更新', 'install-restart from=1 to=2')
  ok(/ INFO  \[主进程\/更新\] install-restart from=1 to=2\n$/.test(read()), 'logMainEvent 写进同一份全局日志')

  rmSync(file, { force: true })
  writeFileSync(file, 'x'.repeat(10 * 1024 ** 2))
  const capped = await compile('src/main/app-log.ts')
  capped.appLog('info', 'test', 'dropped info')
  capped.appLog('error', 'test', 'kept error')
  const tail = readFileSync(file, 'utf8').slice(10 * 1024 ** 2)
  ok(!tail.includes('dropped info') && tail.includes('only errors are kept') && tail.includes('kept error'), '单文件到 10 MB 后只保留错误', tail)

})

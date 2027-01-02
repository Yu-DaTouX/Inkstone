import './lib/test-isolate.mjs'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'

const transcript = [{ id: 'm1', role: 'user', text: '任务' }, { id: 'm2', role: 'assistant', text: '很长的结论' }]

/** 让匹配的文件打不开，像杀毒软件正占着；times 次之后恢复 */
function lockReads(match, times = Infinity) {
  const original = { readFile: fs.readFile, open: fs.open }
  let hits = 0
  const guard = (name) => async (path, ...rest) => {
    if (match(String(path)) && hits < times) {
      hits++
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    }
    return original[name](path, ...rest)
  }
  fs.readFile = guard('readFile')
  fs.open = guard('open')
  syncBuiltinESMExports()
  return { hits: () => hits, release() { Object.assign(fs, original); syncBuiltinESMExports() } }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const { SubagentHistory } = await compile('src/main/subagent-history.ts')
  const { SubagentController } = await compile('src/main/subagents.ts')
  const root = await fs.mkdtemp(join(tmpdir(), 'inkstone-subagent-read-'))
  let seq = 0
  const seed = async (extra = {}) => {
    const id = `sub-read-${++seq}`, dir = join(root, String(seq)), file = join(dir, `${id}.json`)
    await fs.mkdir(dir)
    await fs.writeFile(file, JSON.stringify({ id, task: '任务', rootCwd: root, cwd: root, isolation: 'controlled-cwd', status: 'done', startedAt: 1, endedAt: 2, review: 'pending', transcript, ...extra }))
    return { id, dir, file, stored: async () => JSON.parse(await fs.readFile(file, 'utf8')) }
  }
  const attempt = (work) => work().then(() => null, (error) => error)
  const texts = (items) => items.map((item) => item.text).join('|')
  const both = texts(transcript)
  try {
    {
      const { id, dir, file, stored } = await seed()
      const history = new SubagentHistory(dir)
      await history.load()
      const { run, rootCwd } = history.get(id)
      const lock = lockReads((path) => path === file, 1)
      const error = await attempt(() => history.save({ ...run, review: 'merged' }, rootCwd))
      lock.release()
      const saved = await stored()
      ok(!error && lock.hits() === 1 && saved.review === 'merged' && texts(saved.transcript) === both, '存盘时读失败一次，重试后过程还在', `${error ?? ''} ${saved.transcript.length}`)
    }

    {
      const { id, dir, file, stored } = await seed()
      const history = new SubagentHistory(dir)
      await history.load()
      const { run, rootCwd } = history.get(id)
      const before = await fs.readFile(file, 'utf8')
      const lock = lockReads((path) => path === file)
      const error = await attempt(() => history.save({ ...run, review: 'merged' }, rootCwd))
      lock.release()
      ok(error && await fs.readFile(file, 'utf8') === before, '一直读不到时报错，原文件一个字节不动')
      ok(history.get(id).run.review === 'pending', '没存上就不改内存里的状态')
      await history.save({ ...run, review: 'merged' }, rootCwd)
      const saved = await stored()
      ok(saved.review === 'merged' && texts(saved.transcript) === both, '恢复可读后再存，过程完整')
    }

    {
      const { id, dir, file, stored } = await seed()
      const history = new SubagentHistory(dir)
      await history.load()
      const { run, rootCwd } = history.get(id)
      const damaged = (await fs.readFile(file, 'utf8')).slice(0, -5)
      await fs.writeFile(file, damaged)
      const backups = async () => (await fs.readdir(dir)).filter((name) => name.startsWith(`${id}.json.`) && name.endsWith('.bak'))
      await history.forResume?.(id)
      await history.save({ ...run, review: 'merged' }, rootCwd)
      const names = await backups()
      ok(names.length === 1 && await fs.readFile(join(dir, names[0]), 'utf8') === damaged, '内容坏了时原件另存一份，不重复存', names.join())
      ok((await stored()).review === 'merged', '内容坏了不挡住后面的操作')
    }

    {
      const { id, dir, stored } = await seed({ status: 'running', endedAt: undefined, review: 'none', transcript: [] })
      const session = join(dir, 'sessions', id, 'a.jsonl')
      await fs.mkdir(join(dir, 'sessions', id), { recursive: true })
      await fs.writeFile(session, [
        { type: 'session', version: 3, id: 's', timestamp: '2027-01-01T00:00:00.000Z', cwd: root },
        { type: 'message', id: 'a1', parentId: null, timestamp: '2027-01-01T00:00:01.000Z', message: { role: 'user', content: '任务' } },
        { type: 'message', id: 'a2', parentId: 'a1', timestamp: '2027-01-01T00:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '很长的结论' }] } }
      ].map((entry) => JSON.stringify(entry)).join('\n') + '\n')
      const history = new SubagentHistory(dir)
      const lock = lockReads((path) => path === session)
      await history.load()
      lock.release()
      const { run, rootCwd } = history.get(id)
      ok(run.status === 'cancelled' && run.transcriptOmitted === true, '启动时会话文件打不开，标成「没读到」而不是空')
      await history.save({ ...run, review: 'conflict' }, rootCwd)
      ok(texts((await stored()).transcript) === both, '中断的子代理恢复存盘时，过程从会话文件补回', texts((await stored()).transcript))
    }

    {
      const { id, dir, file, stored } = await seed({ review: 'none' })
      await fs.mkdir(join(dir, 'sessions', id), { recursive: true })
      await fs.writeFile(join(dir, 'sessions', id, 'a.jsonl'), '{}\n')
      const ctrl = new SubagentController({
        cwd: root, archiveDir: dir, onChange: () => {}, onFinished: () => {}, freeMemory: () => 64 * 2 ** 30,
        prepare: async (rootCwd, _id, isolation) => ({ rootCwd, cwd: rootCwd, isolation }),
        createRpc: () => {
          const rpc = new EventEmitter()
          rpc.running = false
          rpc.spawn = () => { rpc.running = true }
          rpc.close = async () => { rpc.running = false }
          rpc.command = async (type) => ({ success: true, data: type === 'get_state' ? {} : undefined })
          return rpc
        }
      })
      try {
        await ctrl.loadHistory()
        const before = await fs.readFile(file, 'utf8')
        const lock = lockReads((path) => path === file)
        const refused = await ctrl.send(id, '接着做', 'steer', { from: 'user' })
        lock.release()
        ok(!refused.ok && !ctrl.runs.has(id) && await fs.readFile(file, 'utf8') === before, '续接时读不到旧过程就不续接，原文件不动', JSON.stringify({ ok: refused.ok }))
        const resumed = await ctrl.send(id, '接着做', 'steer', { from: 'user' })
        ok(resumed.ok && texts((await stored()).transcript) === both, '恢复可读后续接，旧过程还在', resumed.error ?? '')
      } finally {
        await ctrl.stopAll()
      }
    }

    {
      const { id, dir, file, stored } = await seed({ review: 'none' })
      const ctrl = new SubagentController({ cwd: root, archiveDir: dir, onChange: () => {}, onFinished: () => {} })
      await ctrl.loadHistory()
      const lock = lockReads((path) => path === file, 1)
      await ctrl.clearFinished([id])
      lock.release()
      const saved = await stored()
      ok(saved.hidden === true && texts(saved.transcript) === both, '从列表清掉时读失败一次，过程还在')
      await ctrl.stopAll()
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

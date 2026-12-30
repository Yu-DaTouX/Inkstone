#!/usr/bin/env node
import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importTestOutput } from './lib/test-bundle.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const root = await mkdtemp(join(tmpdir(), 'yan-list-parallel-'))
const sessionsDir = join(root, 'sessions')
const projectDir = join(sessionsDir, '-E-fake-project-')
const TMP_OUT = join(root, 'bundles')

for (const dir of [sessionsDir, projectDir, TMP_OUT, join(root, 'data'), join(root, 'pi')]) {
  await mkdir(dir, { recursive: true })
}
process.env.YAN_DATA_DIR = join(root, 'data')
process.env.YAN_PI_DIR = join(root, 'pi')
process.env.YAN_SESSIONS_DIR = sessionsDir

const FS_STUB = 'fs-stub'
const STUB_SOURCE = `
export * from 'node:fs/promises'
import * as real from 'node:fs/promises'

const probe = globalThis.__fsProbe ?? (globalThis.__fsProbe = { inFlight: 0, peak: 0, delayMs: 0 })
const deny = () => globalThis.__fsDeny ?? []

export async function readdir(path, opts) {
  if (String(path) === process.env.YAN_SESSIONS_DIR) probe.rootScans = (probe.rootScans ?? 0) + 1
  const entries = await real.readdir(path, opts)
  await probe.afterRead?.(path)
  return entries
}

export async function open(path, flags) {
  const target = String(path)
  if (deny().some((part) => target.includes(part))) {
    const error = new Error('EACCES: permission denied, open ' + target)
    error.code = 'EACCES'
    throw error
  }
  const fh = await real.open(path, flags)
  probe.opens?.set(target, (probe.opens.get(target) ?? 0) + 1)
  const wrapped = Object.create(fh)
  wrapped.read = async (...args) => {
    if (probe.maxLength !== undefined) probe.maxLength = Math.max(probe.maxLength, args[2])
    probe.inFlight += 1
    if (probe.inFlight > probe.peak) probe.peak = probe.inFlight
    try {
      if (probe.delayMs) await new Promise((done) => setTimeout(done, probe.delayMs))
      return await fh.read(...args)
    } finally {
      probe.inFlight -= 1
    }
  }
  wrapped.close = () => fh.close()
  wrapped.stat = (...args) => fh.stat(...args)
  return wrapped
}
`

const stubPlugin = {
  name: 'fs-stub',
  setup(b) {
    b.onResolve({ filter: /^node:fs\/promises$/ }, (args) => {
      if (args.importer === FS_STUB) return { path: 'node:fs/promises', external: true }
      return { path: FS_STUB, namespace: 'stub' }
    })
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: STUB_SOURCE,
      loader: 'js',
      resolveDir: ROOT
    }))
  }
}

async function bundle(name, plugins) {
  const outfile = join(TMP_OUT, `${name}.mjs`)
  return importTestOutput({
    entryPoints: [join(ROOT, 'src/main/sessions.ts')],
    outfile,
    plugins,
    logLevel: 'error'
  })
}

const plain = await bundle('sessions-plain', [])
const probed = await bundle('sessions-probed', [stubPlugin])

let pass = 0
async function check(label, fn) {
  await fn()
  pass += 1
  process.stdout.write(`  ✓ ${label}\n`)
}

const BASE = Date.UTC(2025, 0, 1)
const created = []

function sessionText({ id, cwd = 'E:\\fake', ts, name, parentSession, messages }) {
  const lines = [
    JSON.stringify({
      type: 'session',
      version: 3,
      id,
      cwd,
      timestamp: new Date(ts).toISOString(),
      ...(parentSession ? { parentSession } : {})
    })
  ]
  if (name) lines.push(JSON.stringify({ type: 'session_info', name }))
  for (const [i, m] of messages.entries()) {
    lines.push(
      JSON.stringify({
        type: 'message',
        id: `${id}-${i}`,
        timestamp: new Date(ts + (i + 1) * 1000).toISOString(),
        message: { role: m.role, content: m.text, timestamp: ts + (i + 1) * 1000 }
      })
    )
  }
  return lines.join('\n') + '\n'
}

async function writeSession(file, spec) {
  const path = join(projectDir, file)
  await writeFile(path, spec.text)
  await utimes(path, new Date(spec.ts), new Date(spec.ts))
  created.push({ file, ts: spec.ts, spec })
  return path
}

async function seed(count, prefix) {
  created.length = 0
  for (const name of await listDir()) await rm(join(projectDir, name), { force: true })
  for (let i = 0; i < count; i++) {
    const ts = BASE + i * 60_000
    const id = `${prefix}-${i}`
    await writeSession(`${prefix}-${String(i).padStart(3, '0')}.jsonl`, {
      ts,
      text: sessionText({
        id,
        ts,
        messages: [
          { role: 'user', text: `第 ${i} 条用户消息` },
          { role: 'assistant', text: `第 ${i} 条回复` },
          { role: 'user', text: `第 ${i} 条追问` }
        ]
      })
    })
  }
}

async function listDir() {
  const { readdir } = await import('node:fs/promises')
  try {
    return await readdir(projectDir)
  } catch {
    return []
  }
}

function resetProbe(delayMs) {
  globalThis.__fsProbe ??= { inFlight: 0, peak: 0, delayMs: 0 }
  globalThis.__fsProbe.inFlight = 0
  globalThis.__fsProbe.peak = 0
  globalThis.__fsProbe.delayMs = delayMs
  globalThis.__fsDeny = []
  return globalThis.__fsProbe
}

try {
  await seed(40, 's')

  await check('40 个会话全部返回，按 mtime 降序且保持顺序', async () => {
    const list = await plain.listSessions(500)
    assert.equal(list.length, 40)
    const names = list.map((item) => item.path.split(/[\\/]/).pop())
    const expected = [...created].sort((a, b) => b.ts - a.ts).map((item) => item.file)
    assert.deepEqual(names, expected)
    assert.deepEqual(list.map((item) => item.updatedAt), [...list].map((item) => item.updatedAt).sort((a, b) => b - a))
  })

  await check('title 取首条用户消息，lastReply 取尾部 assistant', async () => {
    const list = await plain.listSessions(500)
    const newest = list[0]
    assert.equal(newest.title, '第 39 条用户消息')
    assert.equal(newest.lastReply?.text, '第 39 条回复')
    assert.equal(newest.messageCount, 3)
    assert.equal(newest.cwd, 'E:\\fake')
  })

  await check('limit 只取最新的 N 条', async () => {
    const list = await plain.listSessions(5)
    assert.equal(list.length, 5)
    assert.equal(list[0].title, '第 39 条用户消息')
    assert.equal(list[4].title, '第 35 条用户消息')
  })

  await check('缓存命中返回同一 summary 对象', async () => {
    const first = await plain.listSessions(500)
    const second = await plain.listSessions(500)
    assert.equal(first.length, second.length)
    for (let i = 0; i < first.length; i++) assert.equal(second[i], first[i])
  })

  await check('mtime 变化后重建该条 summary，其余仍复用缓存', async () => {
    const before = await plain.listSessions(500)
    const target = join(projectDir, created[10].file)
    const spec = created[10].spec
    await writeFile(target, sessionText({ id: 's-touched', ts: spec.ts + 5_000, messages: [{ role: 'user', text: '改过的标题' }] }))
    await utimes(target, new Date(spec.ts + 5_000), new Date(spec.ts + 5_000))
    const after = await plain.listSessions(500)
    const touched = after.find((item) => item.path === target)
    assert.equal(touched.title, '改过的标题')
    assert.equal(touched.messageCount, 1)
    assert.notEqual(touched, before.find((item) => item.path === target))
    const untouchedBefore = before.find((item) => item.path.endsWith(created[20].file))
    const untouchedAfter = after.find((item) => item.path.endsWith(created[20].file))
    assert.equal(untouchedAfter, untouchedBefore)
  })

  await check('文件消失后不再出现在列表', async () => {
    const target = join(projectDir, created[3].file)
    await rm(target, { force: true })
    const list = await plain.listSessions(500)
    assert.equal(list.length, 39)
    assert.ok(!list.some((item) => item.path === target))
  })

  await check('0 字节与二进制垃圾文件不抛错且不影响其他条目', async () => {
    await writeFile(join(projectDir, 'zz-empty.jsonl'), '')
    await writeFile(join(projectDir, 'zz-garbage.jsonl'), Buffer.from([0, 255, 254, 10, 0, 1, 2]))
    await writeFile(join(projectDir, 'zz-oneline.jsonl'), JSON.stringify({ type: 'session', id: 'one' }) + 'x'.repeat(400_000))
    const list = await plain.listSessions(500)
    assert.equal(list.length, 42)
    assert.equal(list.filter((item) => item.title === '(无标题)').length, 3)
  })

  await check('named 会话用 session_info 名称作标题', async () => {
    const ts = BASE + 10 * 60_000
    await writeSession('named.jsonl', {
      ts,
      text: sessionText({ id: 'named', ts, name: '手工命名', messages: [{ role: 'user', text: '原始标题' }] })
    })
    const list = await plain.listSessions(500)
    const named = list.find((item) => item.id === 'named')
    assert.equal(named.title, '手工命名')
    assert.equal(named.named, true)
  })

  await check('分支会话带 branchOrigin', async () => {
    const parentTs = BASE + 20 * 60_000
    await writeSession('branch-parent.jsonl', {
      ts: parentTs,
      text: sessionText({ id: 'branch-parent', ts: parentTs, messages: [{ role: 'user', text: '父会话标题' }] })
    })
    const childTs = parentTs + 120_000
    const childText = [
      JSON.stringify({ type: 'session', version: 3, id: 'branch-child', cwd: 'E:\\fake', timestamp: new Date(childTs).toISOString(), parentSession: 'branch-parent' }),
      JSON.stringify({ type: 'message', id: 'm0', timestamp: new Date(parentTs).toISOString(), message: { role: 'user', content: '分支起点标题' } }),
      JSON.stringify({ type: 'message', id: 'm1', timestamp: new Date(parentTs + 1000).toISOString(), message: { role: 'assistant', content: '分支起点回复' } }),
      JSON.stringify({ type: 'message', id: 'm2', timestamp: new Date(childTs).toISOString(), message: { role: 'user', content: '子会话标题' } })
    ].join('\n') + '\n'
    const childPath = join(projectDir, 'branch-child.jsonl')
    await writeFile(childPath, childText)
    await utimes(childPath, new Date(childTs), new Date(childTs))
    created.push({ file: 'branch-child.jsonl', ts: childTs, spec: { ts: childTs, text: childText } })
    const list = await plain.listSessions(500)
    const child = list.find((item) => item.id === 'branch-child')
    assert.equal(child.parentSession, 'branch-parent')
    assert.equal(child.branchOrigin, '分支起点标题')
  })

  await check('并发列表共享目录扫描但保留各自上限，下次读取重新扫描', async () => {
    const probe = resetProbe(0)
    await probed.listSessions(500)
    const start = probe.rootScans
    const [short, long] = await Promise.all([probed.listSessions(3), probed.listSessions(6)])
    assert.equal(probe.rootScans, start + 1)
    assert.deepEqual(short, long.slice(0, 3))
    await probed.listSessions(3)
    assert.equal(probe.rootScans, start + 2)
  })

  await check('旧扫描已经读完目录时，新请求仍能看到刚写入的会话', async () => {
    const probe = resetProbe(0)
    const { promise: started, resolve: notify } = Promise.withResolvers()
    const { promise: released, resolve: release } = Promise.withResolvers()
    probe.afterRead = async (path) => {
      if (path !== projectDir) return
      delete probe.afterRead
      notify()
      await released
    }
    const old = probed.listSessions(500)
    try {
      await started
      const ts = BASE + 90 * 60_000
      const path = await writeSession('after-scan.jsonl', { ts, text: sessionText({ id: 'after-scan', ts, messages: [] }) })
      const recent = await probed.listSessions(500)
      release()
      assert.ok(recent.some(item => item.path === path))
      assert.ok(!(await old).some(item => item.path === path))
    } finally {
      release()
      delete probe.afterRead
    }
  })

  await check('从跨块的大工具结果向前找回复，保持首尾文本和 UTF-8', async () => {
    await seed(0, 'large')
    const answer = '结论🙂'.repeat(48000)
    const text = sessionText({ id: 'large', ts: BASE, messages: [
      { role: 'user', text: '开头' }, { role: 'assistant', text: answer },
      { role: 'toolResult', text: 'x'.repeat(3 * 1024 * 1024) }
    ] })
    await writeSession('large.jsonl', { ts: BASE, text })
    const [row] = await plain.listSessions(5)
    assert.equal(row.lastReply?.text, answer.slice(0, 180))
    assert.equal(row.title, '开头')
  })

  await check('并发池确实并行且不超过 8', async () => {
    await seed(24, 'p')
    const probe = resetProbe(3)
    const list = await probed.listSessions(500)
    assert.equal(list.length, 24)
    assert.ok(probe.peak >= 2, `peak=${probe.peak} 说明仍是串行`)
    assert.ok(probe.peak <= 8, `peak=${probe.peak} 超过并发上限`)
  })

  await check('并发列表对同一版本的会话只读一次摘要', async () => {
    await seed(6, 'dup')
    const probe = resetProbe(2)
    probe.opens = new Map()
    probe.maxLength = 0
    const [a, b] = await Promise.all([probed.listSessions(500), probed.listSessions(500)])
    const perFile = [...probe.opens.entries()].filter(([path]) => path.includes('dup-')).map(([, count]) => count)
    delete probe.opens
    assert.equal(perFile.length, 6)
    assert.ok(perFile.every((count) => count === 1), `短会话的头部、尾部、计数共用一次打开：${perFile.join(',')}`)
    assert.ok(probe.maxLength > 0 && probe.maxLength < 1024, '小文件不按头部上限分配读取窗口')
    delete probe.maxLength
    assert.ok(a.every((item) => item.messageCount === 3 && item.lastReply?.text.includes('回复')))
    assert.deepEqual(a.map((item) => item.path), b.map((item) => item.path))
    for (let i = 0; i < a.length; i++) assert.equal(a[i], b[i])
  })

  await check('头部容量内外的尾部、模型和未换行计数一致，含跨块回复与坏行', async () => {
    await seed(0, 'boundary')
    for (const size of [96 * 1024 - 1, 96 * 1024, 96 * 1024 + 1]) {
      const head = sessionText({ id: `s-${size}`, ts: BASE, messages: [{ role: 'user', text: '开头' }] })
      const tail = JSON.stringify({ type: 'message', id: 'answer', timestamp: new Date(BASE + 2000).toISOString(), message: { role: 'assistant', model: 'demo', content: '答复' + 'a'.repeat(66000) } })
      const broken = '\r\n{"type":"message","nested":{"type":"message"}'
      const pad = size - Buffer.byteLength(head + '\n' + tail + broken)
      await writeSession(`s-${size}.jsonl`, { ts: BASE + size, text: head + ' '.repeat(pad) + '\n' + tail + broken })
    }
    const rows = await probed.listSessions(500)
    assert.equal(rows.length, 3)
    for (const row of rows) {
      assert.equal(row.title, '开头')
      assert.equal(row.lastReply?.text, '答复' + 'a'.repeat(178))
      assert.equal(row.model, 'demo')
      assert.equal(row.lastActivityAt, BASE + 2000)
      assert.equal(row.messageCount, 3)
    }
  })

  await check('归档候选只读头部与尾部，不计消息数也不写摘要缓存', async () => {
    await seed(5, 'arc')
    const probe = resetProbe(0)
    probe.opens = new Map()
    const candidates = await probed.listSessionArchiveCandidates([])
    const perFile = [...probe.opens.entries()].filter(([path]) => path.includes('arc-')).map(([, count]) => count)
    delete probe.opens
    assert.equal(candidates.length, 5)
    assert.ok(perFile.every((count) => count === 1), `归档头尾只开一次：${perFile.join(',')}`)
    assert.ok(candidates.every((item) => item.messageCount === undefined))
    const summaries = await probed.listSessions(500, [])
    for (const item of candidates) {
      const full = summaries.find((summary) => summary.path === item.path)
      assert.equal(full.messageCount, 3, '归档扫描没有留下缺字段的摘要')
      assert.equal(item.id, full.id)
      assert.equal(item.lastActivityAt, full.lastActivityAt)
      assert.equal(item.scope, full.scope)
    }
    const again = await probed.listSessionArchiveCandidates([])
    assert.deepEqual(again.map((item) => item.id).sort(), candidates.map((item) => item.id).sort())
  })

  await check('单个文件打开失败只跳过该条，其余顺序不变', async () => {
    await seed(12, 'd')
    resetProbe(0)
    globalThis.__fsDeny = ['d-003.jsonl', 'd-007.jsonl']
    const list = await probed.listSessions(500)
    const expected = [...created]
      .sort((a, b) => b.ts - a.ts)
      .map((item) => item.file)
      .filter((file) => !file.includes('d-003') && !file.includes('d-007'))
    assert.equal(list.length, 10)
    assert.deepEqual(list.map((item) => item.path.split(/[\\/]/).pop()), expected)
  })
} finally {
  await rm(root, { recursive: true, force: true })
}

process.stdout.write(`\n${pass} passed\n`)

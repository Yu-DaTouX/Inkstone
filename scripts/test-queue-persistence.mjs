#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { createTestReport } from './lib/test-report.mjs'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importTestFile } from './lib/test-bundle.mjs'

const root = await mkdtemp(join(tmpdir(), 'yan-queue-persistence-'))
const dataDir = join(root, 'data')
process.env.YAN_DATA_DIR = dataDir
process.env.YAN_PI_DIR = join(root, 'pi')
await mkdir(dataDir, { recursive: true })

const { report, check } = createTestReport()
const sourceOf = (relative) => fileURLToPath(new URL(relative, import.meta.url)).replace(/\\/g, '/')
const outfile = join(root, 'queue-persistence.mjs')
const queue = await importTestFile(sourceOf('../src/main/queue-persistence.ts'), outfile)
const { QUEUE_RECOVERY_DIR, saveQueue, loadQueue, clearQueueFile, pruneReclaimedQueues, RECLAIMED_QUEUE_MAX_AGE_MS } = queue
const fileOf = (sessionId) => join(QUEUE_RECOVERY_DIR, `${sessionId}.json`)

process.stdout.write('▌排队消息落盘与读回\n')
await check('空队列不落盘', async () => {
  await saveQueue({ sessionId: 'session-empty', steering: [], followUp: [] })
  const saved = await loadQueue('session-empty')
  assert.equal(saved, null)
})

await check('插话与排队分开保存并能原样读回', async () => {
  const at = Date.now()
  await saveQueue({ sessionId: 'session-a', steering: ['补充要求：先跑类型检查'], followUp: ['再补测试'] })
  const saved = await loadQueue('session-a')
  assert.equal(saved.version, 2)
  assert.equal(saved.sessionId, 'session-a')
  assert.deepEqual(saved.steering, ['补充要求：先跑类型检查'])
  assert.deepEqual(saved.followUp, ['再补测试'])
  assert.ok(saved.at >= at && saved.at <= Date.now())
})

await check('写入是原子的，目录里不留临时文件', async () => {
  const names = await readdir(QUEUE_RECOVERY_DIR)
  assert.deepEqual(names.filter((name) => name.startsWith('session-a')), ['session-a.json'])
})

await check('按会话隔离，互不覆盖', async () => {
  await saveQueue({ sessionId: 'session-b', steering: ['另一个会话的排队'], followUp: [] })
  assert.deepEqual((await loadQueue('session-a')).steering, ['补充要求：先跑类型检查'])
  assert.deepEqual((await loadQueue('session-b')).steering, ['另一个会话的排队'])
  assert.equal(await loadQueue('session-missing'), null)
})

await check('后写覆盖前写（保留最后一次队列快照）', async () => {
  await saveQueue({ sessionId: 'session-a', steering: ['第一条'], followUp: [] })
  await saveQueue({ sessionId: 'session-a', steering: ['第一条', '第二条'], followUp: ['第三条'] })
  const saved = await loadQueue('session-a')
  assert.deepEqual(saved.steering, ['第一条', '第二条'])
  assert.deepEqual(saved.followUp, ['第三条'])
})

await check('清空后文件消失', async () => {
  await clearQueueFile('session-b')
  assert.equal(existsSync(fileOf('session-b')), false)
  assert.equal(await loadQueue('session-b'), null)
  await clearQueueFile('session-b')
})

process.stdout.write('\n▌内容清洗\n')
const png = { data: 'iVBORw0KGgo=', mimeType: 'image/png' }
await check('空白项被丢弃，带图片的项连图片一起保存', async () => {
  await saveQueue({ sessionId: 'session-c', items: { steering: [{ text: '   ' }, { text: '有内容的', images: [png, png] }], followUp: [] } })
  const saved = await loadQueue('session-c')
  assert.deepEqual(saved.steering, ['有内容的'])
  assert.deepEqual(saved.items.steering, [{ text: '有内容的', images: [png, png] }])
})

await check('只有图片没有文本的排队项也完整保存', async () => {
  await saveQueue({ sessionId: 'session-images', items: { steering: [], followUp: [{ text: '', images: [png] }] } })
  const saved = await loadQueue('session-images')
  assert.deepEqual(saved.steering, [])
  assert.deepEqual(saved.items.followUp, [{ text: '', images: [png] }])
})

await check('旧超限队列完整读写，不截断长文本或末尾条目', async () => {
  const long = 'x'.repeat(30_000)
  await saveQueue({
    sessionId: 'session-long',
    steering: Array.from({ length: 210 }, (_, index) => `${long}-${index}`),
    followUp: []
  })
  const saved = await loadQueue('session-long')
  assert.equal(saved.steering.length, 210)
  assert.equal(saved.steering.at(-1), `${long}-209`)
  assert.equal(saved.steering[0], `${long}-0`)
})

await check('旧版 v1 文件仍能读回，并报告当时没存下的图片数', async () => {
  await mkdir(QUEUE_RECOVERY_DIR, { recursive: true })
  await writeFile(fileOf('session-v1'), JSON.stringify({ version: 1, sessionId: 'session-v1', at: 5, steering: ['旧插话'], followUp: [], images: 2 }))
  const saved = await loadQueue('session-v1')
  assert.deepEqual(saved.steering, ['旧插话'])
  assert.deepEqual(saved.items.steering, [{ text: '旧插话' }])
  assert.equal(saved.lostImages, 2)
})

await check('回填后留一份 .reclaimed 备份，不再重复回填', async () => {
  await saveQueue({ sessionId: 'session-reclaim', steering: ['回填我'], followUp: [] })
  assert.deepEqual((await loadQueue('session-reclaim', { onArchiveFailure: assert.fail })).steering, ['回填我'])
  assert.equal(existsSync(fileOf('session-reclaim')), false)
  assert.equal(existsSync(`${fileOf('session-reclaim')}.reclaimed`), true)
  assert.equal(await loadQueue('session-reclaim'), null)
})

await check('归档失败保留源，后续清除不覆盖唯一副本，修复后可重试', async () => {
  const id = 'session-archive-fault'
  const archive = `${fileOf(id)}.reclaimed`
  await saveQueue({ sessionId: id, followUp: ['保留'] })
  await mkdir(archive)
  let warned = false
  assert.deepEqual((await loadQueue(id, { onArchiveFailure: () => { warned = true } })).followUp, ['保留'])
  assert.equal(warned, true)
  await assert.rejects(clearQueueFile(id))
  await assert.rejects(saveQueue({ sessionId: id, followUp: ['替换'] }))
  assert.deepEqual((await loadQueue(id)).followUp, ['保留'])
  await rm(archive, { recursive: true })
  await clearQueueFile(id)
  assert.deepEqual(JSON.parse(await readFile(archive, 'utf8')).followUp, ['保留'])
})

await check('回收与同时到达的新快照不串：归档旧草稿，保留新快照', async () => {
  const id = 'session-reclaim-race'
  await saveQueue({ sessionId: id, followUp: ['旧'] })
  const [saved] = await Promise.all([loadQueue(id, { onArchiveFailure: assert.fail }), saveQueue({ sessionId: id, followUp: ['新'] })])
  assert.deepEqual(saved.followUp, ['旧'])
  assert.deepEqual(JSON.parse(await readFile(`${fileOf(id)}.reclaimed`, 'utf8')).followUp, ['旧'])
  assert.deepEqual((await loadQueue(id)).followUp, ['新'])
})

process.stdout.write('\n▌坏文件自愈\n')
await check('非法 JSON 读回 null 并移开坏文件', async () => {
  await mkdir(QUEUE_RECOVERY_DIR, { recursive: true })
  const target = fileOf('session-broken')
  await writeFile(target, '{ not json')
  assert.equal(await loadQueue('session-broken'), null)
  assert.equal(existsSync(target), false)
})

await check('损坏队列先保留原件，移不开时不允许保存或清除覆盖', async () => {
  for (const [i, raw] of ['\0'.repeat(64), '', '{"items":', '[]', '{"version":2,"sessionId":"broken4","items":false}'].entries()) {
    const id = 'broken' + i
    await writeFile(fileOf(id), raw)
    assert.equal(await loadQueue(id), null)
    await saveQueue({ sessionId: id, steering: ['新'] })
    const copies = (await readdir(QUEUE_RECOVERY_DIR)).filter(name => name.startsWith(id + '.json.corrupt-'))
    assert.equal(copies.length, 1)
    assert.equal(await readFile(join(QUEUE_RECOVERY_DIR, copies[0]), 'utf8'), raw)
  }
  const id = 'blocked'
  await mkdir(fileOf(id))
  await assert.rejects(loadQueue(id))
  await assert.rejects(clearQueueFile(id))
  await assert.rejects(saveQueue({ sessionId: id, steering: ['新'] }))
  await rm(fileOf(id), { recursive: true })
  await saveQueue({ sessionId: id, steering: ['可重试'] })
})

await check('仅缺一侧时保留副本并回填另一侧为草稿，不接受类型错误', async () => {
  const id = 'half'
  const raw = JSON.stringify({ version: 1, sessionId: id, steering: ['草稿'] })
  await writeFile(fileOf(id), raw)
  const draft = await loadQueue(id, { onArchiveFailure: assert.fail })
  assert.deepEqual(draft.items, { steering: [{ text: '草稿' }], followUp: [] })
  const backup = (await readdir(QUEUE_RECOVERY_DIR)).find(name => name.startsWith(id + '.json.corrupt-'))
  assert.equal(await readFile(join(QUEUE_RECOVERY_DIR, backup), 'utf8'), raw)
  assert.equal(await loadQueue(id), null)
  for (const invalid of [{ followUp: null }, { version: 3 }, { sessionId: 'other' }]) {
    await writeFile(fileOf(id), JSON.stringify({ ...JSON.parse(raw), ...invalid }))
    assert.equal(await loadQueue(id), null)
  }
})

await check('版本或会话不匹配时不采用', async () => {
  const target = fileOf('session-version')
  await writeFile(target, JSON.stringify({ version: 3, sessionId: 'session-version', at: 1, steering: ['未来格式'], followUp: [], images: 0 }))
  assert.equal(await loadQueue('session-version'), null)
  await writeFile(target, JSON.stringify({ version: 1, sessionId: 'someone-else', at: 1, steering: ['串会话'], followUp: [], images: 0 }))
  assert.equal(await loadQueue('session-version'), null)
})

await check('读回内容与磁盘文件一致', async () => {
  const raw = JSON.parse(await readFile(fileOf('session-a'), 'utf8'))
  assert.deepEqual(raw.steering, ['第一条', '第二条'])
  assert.equal(raw.version, 2)
})

process.stdout.write('\n▌连续写入合并\n')
await check('连续保存只写最后一版，等待中的写入共用一次落盘', async () => {
  const slow = loadQueue('session-merge')
  const first = saveQueue({ sessionId: 'session-merge', followUp: ['一'] })
  const second = saveQueue({ sessionId: 'session-merge', followUp: ['一', '二'] })
  const third = saveQueue({ sessionId: 'session-merge', followUp: ['一', '二', '三'] })
  assert.equal(second, first)
  assert.equal(third, first)
  await slow
  await third
  assert.deepEqual((await loadQueue('session-merge')).followUp, ['一', '二', '三'])
})

await check('保存与清除交替时按调用顺序生效', async () => {
  const a = saveQueue({ sessionId: 'session-order', followUp: ['旧'] })
  const b = clearQueueFile('session-order')
  const c = saveQueue({ sessionId: 'session-order', followUp: ['新'] })
  assert.notEqual(c, a)
  await Promise.all([a, b, c])
  assert.deepEqual((await loadQueue('session-order')).followUp, ['新'])
  await saveQueue({ sessionId: 'session-order', followUp: ['再新'] })
  await clearQueueFile('session-order')
  assert.equal(await loadQueue('session-order'), null)
})

await check('回填过的 .reclaimed 备份 30 天后清掉，新的与待恢复文件不动', async () => {
  const { utimes } = await import('node:fs/promises')
  await mkdir(QUEUE_RECOVERY_DIR, { recursive: true })
  const old = join(QUEUE_RECOVERY_DIR, 'old.json.reclaimed')
  const fresh = join(QUEUE_RECOVERY_DIR, 'fresh.json.reclaimed')
  const live = join(QUEUE_RECOVERY_DIR, 'live.json')
  for (const file of [old, fresh, live]) await writeFile(file, '{}')
  const past = new Date(Date.now() - RECLAIMED_QUEUE_MAX_AGE_MS - 60_000)
  await utimes(old, past, past)
  await utimes(live, past, past)
  assert.equal(await pruneReclaimedQueues(), 1)
  assert.equal(existsSync(old), false)
  assert.equal(existsSync(fresh), true)
  assert.equal(existsSync(live), true)
})

process.stdout.write(`\n排队消息持久化：${report.pass} 通过 / ${report.fail} 失败\n`)
if (report.fail || report.pass === 0) process.exitCode = 1

import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

// 显式运行 --android-share-jvm；在 JVM 中保留分享入口与接收函数，替换 Android 框架、压图和本地存储。
if (process.argv.includes('--android-share-jvm')) {
  const { execFileSync } = await import('node:child_process')
  const { mkdir, mkdtemp, rm } = await import('node:fs/promises')
  const mobile = 'android/app/src/main/java/com/yudatoux/yan/mobile'
  const shortcuts = await readFile(join(mobile, 'Shortcuts.kt'), 'utf8')
  const model = await readFile(join(mobile, 'AppModel.kt'), 'utf8')
  const activity = shortcuts.match(/class ShareActivity : Activity\(\) \{[\s\S]*?^\}/m)?.[0]
  const receive = model.match(/^    fun receiveShared\([\s\S]*?^    \}/m)?.[0]
  assert.ok(activity && receive)
  await mkdir('out', { recursive: true })
  const dir = await mkdtemp('out/share-owner-')
  try {
    await writeFile(join(dir, 'ShareTest.kt'), `package fixture.share
import com.yudatoux.yan.mobile.Draft
import com.yudatoux.yan.mobile.core.ImageInput
import com.yudatoux.yan.mobile.core.sharedText
import com.yudatoux.yan.mobile.ui.MAX_IMAGES
import kotlinx.coroutines.*

class Bundle
class MainActivity
class Uri(val scheme: String = "content")
class Intent(context: Activity? = null, target: Class<*>? = null) {
    companion object {
        const val ACTION_SEND_MULTIPLE = 1; const val ACTION_PROCESS_TEXT = 2; const val EXTRA_STREAM = 3
        const val EXTRA_PROCESS_TEXT = 4; const val EXTRA_SUBJECT = 5; const val EXTRA_TEXT = 6; const val FLAG_ACTIVITY_NEW_TASK = 7
    }
    val action = 0
    fun addFlags(value: Int) = this
    fun getCharSequenceExtra(key: Int): String? = null
    fun getStringExtra(key: Int) = if (key == EXTRA_TEXT) "only-A" else null
}
object IntentCompat {
    fun getParcelableArrayListExtra(intent: Intent, key: Int, type: Class<Uri>) = listOf(Uri())
    fun getParcelableExtra(intent: Intent, key: Int, type: Class<Uri>) = Uri()
}
open class Activity {
    lateinit var application: InkstoneApp
    val intent = Intent()
    val reading = CompletableDeferred<Unit>(); val resume = CompletableDeferred<Unit>()
    val done = CompletableDeferred<Unit>()
    open fun onCreate(savedInstanceState: Bundle?) {}
    fun startActivity(intent: Intent) {}
    fun finish() { done.complete(Unit) }
}
suspend fun shrink(page: Activity, uri: Uri): ImageInput? {
    page.reading.complete(Unit); page.resume.await()
    return ImageInput("image/png", "AA==")
}
${activity}
class Client(val id: String) { val connection get() = this }
class InkstoneApp(val model: Model)
class Model(val scope: CoroutineScope) {
    var client: Client? = Client("A")
    val connection get() = client?.connection
    val drafts = mutableMapOf<String, Draft>()
    val booting = false; var wanted: (() -> Unit)? = null; var error = ""
    fun openNew(owner: String) {}
    fun restoreDraft(c: Client, sid: String?): Job? = null
${receive}
}
class ShareTest {
    @org.junit.Test fun switchDuringDecode() = runBlocking {
        withTimeout(5000) {
            val model = Model(this)
            val page = ShareActivity().apply { application = InkstoneApp(model) }
            val original = Draft("B original")
            model.drafts["B|null|"] = original
            page.onCreate(null)
            page.reading.await()
            model.client = Client("B")
            page.resume.complete(Unit)
            page.done.await()
            yield()
            org.junit.Assert.assertEquals("A share cannot enter B", original, model.drafts["B|null|"])
        }
    }
}
`)
    await writeFile(join(dir, 'test.gradle'), `gradle.beforeProject { p ->
  if (p.path == ':app') p.pluginManager.withPlugin('com.android.application') {
    p.android.sourceSets.test.kotlin.srcDir(new File(p.rootDir, '../${dir}'))
  }
}`)
    const args = ['-I', `../${dir}/test.gradle`, ':app:testDebugUnitTest', '--tests', 'fixture.share.ShareTest',
      '-Pkotlin.incremental=false', '--offline', '--max-workers=2', '--no-daemon']
    const win = process.platform === 'win32'
    execFileSync(win ? 'cmd.exe' : './gradlew', win ? ['/d', '/c', '.\\gradlew.bat', ...args] : args,
      { cwd: 'android', windowsHide: true, stdio: 'inherit' })
  } finally { await rm(dir, { recursive: true, force: true }) }
}

await runSuite(import.meta.url, async ok => {
  const { RemoteSendReceipts, RemoteClient, RemoteHttpError, RemoteEventStream, RemoteRefresh, mergeHistoryTail } = await importTestBundle({
    stdin: {
      contents: `
        export { RemoteSendReceipts } from './src/main/remote-send-receipts'
        export { RemoteClient, RemoteHttpError, RemoteEventStream } from './src/web-remote/src/api/client'
        export { RemoteRefresh, mergeHistoryTail } from './src/web-remote/src/api/refresh'`,
      resolveDir: process.cwd(), loader: 'ts'
    }, alias: { '@shared': `${process.cwd()}/src/shared` }
  })
  await withTestDir('remote-send-recovery-', async dir => {
    let now = Date.now()
    const open = () => new RemoteSendReceipts(dir, () => now)
    const store = open()
    let calls = 0
    const run = async () => { calls++; return { ok: true, data: { text: '不落盘的正文' } } }
    const send = (db, fingerprint = 'fp') => db.execute('phone', 'send-test-1', fingerprint, run)
    const results = await Promise.all([send(store), send(store)])
    assert.ok(results.some(r => r.ok))
    now += 3_600_000
    const restarted = open()
    assert.equal(await restarted.lookup('other-phone', 'send-test-1'), 'missing')
    assert.equal((await send(restarted, 'different-session')).code, 'idempotency_key_reused')
    assert.equal((await send(restarted)).ok, true)
    assert.equal(calls, 1)
    const raw = await readFile(join(dir, 'remote-send-receipts.json'), 'utf8')
    ok(!raw.includes('不落盘的正文') && !raw.includes('send-test-1'), '并发和跨重启重试只执行一次，磁盘不留原文、幂等键')
    {
      const file = join(dir, 'remote-send-receipts.json')
      const [accepted] = JSON.parse(raw)
      await writeFile(file, JSON.stringify([{ ...accepted, state: 'damaged' }]))
      try {
        assert.equal((await send(open())).code, 'send_uncertain')
        assert.equal(calls, 1, '回执状态损坏但请求标识仍在，不能再次执行已接收的请求')
      } finally {
        await writeFile(file, raw)
      }
    }

    await assert.rejects(restarted.execute('phone', 'send-test-2', 'fp2', async () => { throw Error('interrupted') }))
    const next = open()
    assert.equal((await next.execute('phone', 'send-test-2', 'fp2', run)).code, 'send_uncertain')
    assert.equal(calls, 1)
    now += 49 * 3600_000
    ok(await next.lookup('phone', 'send-test-2') === 'missing', '执行中断保留占位，不猜测结果，回执按期失效')

    const file = join(dir, 'remote-send-receipts.json')
    const warn = console.warn
    console.warn = () => undefined
    try {
      await writeFile(file, '[{"id":"')
      const retry = open()
      const backups = async () => (await readdir(dir)).filter(name => name.includes('.corrupt-')).length
      assert.equal(await retry.lookup('phone', 'lost'), 'pending')
      const count = await backups()
      assert.equal(await open().lookup('phone', 'lost'), 'pending')
      assert.equal(await backups(), count, '重启不会重复备份同一个坏表')
      assert.equal((await retry.execute('phone', 'send-test-3', 'fp3', run)).ok, true)
      const row = JSON.parse(await readFile(file, 'utf8')).find(row => row.state === 'accepted')
      await writeFile(file, JSON.stringify([row, null, { id: 'bad' }]))
      ok(await open().lookup('phone', 'send-test-3') === 'accepted' && (await readdir(dir)).some(name => name.includes('.corrupt-')), '损坏回执保留可查的行，不把未知请求当成新请求')
      assert.equal(await open().lookup('phone', 'send-test-4'), 'pending')
      now += 49 * 3600_000
      assert.equal(await open().lookup('phone', 'send-test-4'), 'missing')
    } finally {
      console.warn = warn
    }
  })

  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = Object.create(null)
  Object.defineProperties(storage, {
    getItem: { value: key => storage[key] ?? null }, setItem: { value: (key, value) => { storage[key] = value } },
    removeItem: { value: key => { delete storage[key] } }
  })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  try {
    const connect = (hostKey = 'host1') => new RemoteClient({ deviceId: 'phone', relay: { hostKey, clientKey: 'client' } })
    const testCache = connect().reading
    testCache.open('private-session')
    testCache.saveIndex([{ id: 'private-session', title: '保密标题' }])
    testCache.save('private-session', [{ id: 'm1', text: '保密内容' }])
    testCache.remember('private-session', { id: 'm1', offset: -15 })
    await new Promise(resolve => setTimeout(resolve, 160))
    assert.doesNotMatch(JSON.stringify(storage), /private-session|保密/)
    const reopened = connect().reading
    assert.equal(reopened.last(), 'private-session')
    assert.equal(reopened.index()[0].title, '保密标题')
    assert.equal(reopened.open('private-session')[0].text, '保密内容')
    assert.equal(reopened.point('private-session').offset, -15)
    const other = connect('host2').reading
    assert.deepEqual(other.open('private-session'), [])
    assert.equal(other.point('private-session'), undefined)
    other.clear()
    reopened.clear()
    assert.equal(Object.keys(storage).length, 0)
    ok(true, '阅读缓存、位置和标题加密保存，跨电脑隔离，解除配对清理')
    const tab = connect()
    const offline = connect()
    const sent = []
    offline.call = async (_, args, opts) => { sent.push(opts.key); throw new RemoteHttpError(0, 'offline') }
    await assert.rejects(offline.send('s1', '第一条消息'))
    await assert.rejects(offline.send('s2', '第二条消息', [{ mimeType: 'image/png', data: 'image-body-not-stored' }]))
    assert.equal(Object.keys(storage).length, 2)
    assert.doesNotMatch(JSON.stringify(storage), /消息|image-body-not-stored/)
    assert.equal(connect('host2').outbox.latest('s1'), undefined)
    const restored = connect()
    const tabCalls = []
    tab.call = async (action, args) => {
      tabCalls.push(action)
      assert.equal(args.key, sent[1])
      return { state: 'accepted' }
    }
    await tab.send('s2', '第二条消息', [{ mimeType: 'image/png', data: 'image-body-not-stored' }])
    assert.deepEqual(tabCalls, ['session.receipt'], '另一个早已打开的标签重试前也要查原回执')
    const actions = []
    restored.call = async (action, args, opts) => {
      actions.push(action)
      if (action === 'session.receipt') return { state: args.key === sent[1] ? 'accepted' : 'missing' }
      assert.equal(opts.key, sent[0])
      return {}
    }
    assert.equal((await restored.recoverSend('s1')).text, '第一条消息')
    assert.equal(await restored.recoverSend('s2'), undefined)
    assert.deepEqual(actions, ['session.receipt', 'session.receipt'])
    await restored.send('s1', '第一条消息')
    assert.equal(connect().outbox.latest('s1'), undefined)
    ok(actions.filter(a => a === 'session.send').length === 1, '换电脑隔离，刷新后只查回执，手动重试复用原键，已送达不重发')
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  }

  const events = []
  const stream = new RemoteEventStream({}, { onEvent: e => events.push(e.seq), onResync: e => events.push(e.reason) })
  const ready = (streamId, latestSeq) => stream.dispatch(`event: ready\ndata: ${JSON.stringify({ streamId, latestSeq })}`)
  const emit = seq => stream.dispatch(`event: state\ndata: ${JSON.stringify({ seq })}`)
  ready('first', 0)
  emit(1); emit(1); emit(3); emit(4)
  ready('second', 10)
  emit(5); emit(10); emit(11)
  assert.deepEqual(events, [1, 'buffer_overflow', 4, 'server_restarted', 11])
  const sync = new RemoteRefresh()
  for (let i = 0; i < 10; i++) sync.recordRead(false)
  assert.equal(sync.readDelay, 8000)
  sync.recordRead(true)
  ok(sync.readDelay === 500, '重复事件去重，跳号和重启补快照，弱网补读退避、恢复后复位')
  const status = (seq, text) => ({ seq, channel: 'status', payload: { key: 'inkstone_prompt_suggestion', text }, runtime: { sessionId: 's1' } })
  const finishStatus = sync.beginHistory('s1')
  sync.accept(status(4, '旧'), 's1')
  sync.accept(status(6, '新'), 's1')
  assert.deepEqual(finishStatus(5).map(event => event.seq), [6])
  ok(!sync.accept(status(5, '旧'), 's1') && sync.accept(status(7, '新'), 's1'), '重放的旧预测不盖掉历史里更新的')

  // 读历史途中又到了两条增量，其中一条快照里已经有了
  const delta = (seq, textDelta) => ({ channel: 'msg-update', seq, payload: { id: 'm1', patch: { textDelta } } })
  const live = new RemoteRefresh()
  let shown = { messages: [{ id: 'm1', role: 'assistant', text: '先看日志，' }] }
  const apply = event => { shown = { messages: shown.messages.map(m => ({ ...m, text: m.text + event.payload.patch.textDelta })) } }
  const finish = live.beginHistory('s1')
  for (const event of [delta(1, '所以建议'), delta(2, '先备份')]) if (live.accept(event, 's1')) apply(event)
  const replay = finish(1)
  shown = mergeHistoryTail(shown, { messages: [{ id: 'm1', role: 'assistant', text: '先看日志，所以建议' }] }, live.ledger)
  replay.forEach(apply)
  ok(shown.messages[0].text === '先看日志，所以建议先备份', '读历史途中到的增量只加一遍', shown.messages[0].text)
})

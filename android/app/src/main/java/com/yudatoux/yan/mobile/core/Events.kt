package com.yudatoux.yan.mobile.core

import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull

enum class Link { Connecting, Open, Reconnecting }

internal data class EventWatch(val next: Long, val probe: Boolean)
internal fun eventWatch(idle: Long, active: Boolean): EventWatch = when {
    !active -> EventWatch(10_000, false)
    idle < 10_000 -> EventWatch(10_000 - idle.coerceAtLeast(0), false)
    else -> EventWatch(10_000, true)
}

internal fun retryDelay(wait: Long, active: Boolean) = if (active) wait.coerceAtMost(5_000) else wait
internal fun probeTimeout(active: Boolean) = if (active) 8_000L else 3_000L

private fun elapsed() = TimeUnit.NANOSECONDS.toMillis(System.nanoTime())

internal class EventCursor {
    var last = 0L; private set
    private var stream: String? = null
    private var replayThrough: Long? = null
    var replaying = false; private set

    fun ready(id: String?, latest: Long): Boolean {
        // 只有冷启动补来的是旧事件；断线重连补来的手机从没收到过，照常提醒
        val changed = stream != null && id != null && stream != id
        if (changed) replayThrough = 0L else if (replayThrough == null) replayThrough = latest
        stream = id
        // 旧游标超出服务器范围时，由紧跟的 resync 帧统一补读。
        if (changed && last <= latest) { last = latest; return true }
        return false
    }

    fun reset(seq: Long) { last = seq; replayThrough = 0L; replaying = false }
    fun accept(seq: Long, resync: () -> Unit): Boolean {
        if (seq <= last) return false
        val gap = (last > 0 || replayThrough == 0L) && seq > last + 1
        last = seq
        replaying = seq <= (replayThrough ?: 0L)
        if (gap) { resync(); return false }
        return true
    }
}

/** handler 都在 scope 的线程里按序调用；隧道能回包但事件流停滞时仍由 65 秒兜底。 */
class EventStream(
    private val client: RemoteClient, private val scope: CoroutineScope,
    private val onEvent: (Envelope) -> Unit, private val onResync: () -> Unit, private val onLink: (Link) -> Unit, private val onUnauthorized: (upgrade: Boolean) -> Unit,
    private val active: () -> Boolean
) {
    private sealed interface Signal {
        class Started(val status: Int) : Signal
        class Ready(val id: String?, val latest: Long) : Signal
        class Item(val event: Envelope) : Signal
        class Resync(val seq: Long) : Signal
        class Ended(val error: Exception?) : Signal
    }

    private val wakeUp = Channel<Unit>(Channel.CONFLATED)
    private val cursor = EventCursor()
    val replaying get() = cursor.replaying
    @Volatile private var lastActivity = elapsed()
    private var job: Job? = null

    fun start() { job = scope.launch { run() } }
    fun stop() { job?.cancel() }

    /** 回到前台或网络变化：正在等退避就立刻重试，太久没动静就重建隧道 */
    fun wake(force: Boolean = false, networkChanged: Boolean = false) {
        if (job?.isActive != true) return
        wakeUp.trySend(Unit)
        if (force || elapsed() - lastActivity > 55_000) {
            lastActivity = elapsed()
            client.tunnel.reset()
        } else client.tunnel.probe(networkChanged, probeTimeout(active()))
    }

    private suspend fun run() = coroutineScope {
        launch {
            var next = 10_000L
            while (true) {
                delay(next)
                val idle = elapsed() - lastActivity
                val watch = eventWatch(idle, active())
                next = watch.next
                if (idle > 65_000) { lastActivity = elapsed(); client.tunnel.reset() }
                else if (watch.probe) client.tunnel.probe(false, probeTimeout(true))
            }
        }
        var wait = 1_000L
        var rotated = false
        while (true) {
            if (!rotated) onLink(if (cursor.last > 0) Link.Reconnecting else Link.Connecting)
            rotated = false
            lastActivity = elapsed()
            val signals = Channel<Signal>(Channel.UNLIMITED)
            val reader = launch { signals.send(Signal.Ended(read(signals))) }
            var opened = false
            for (signal in signals) {
                when (signal) {
                    is Signal.Started -> {
                        if (signal.status == 401) { reader.cancel(); onUnauthorized(false); return@coroutineScope cancelSelf() }
                        if (signal.status == 200) { opened = true; onLink(Link.Open) }
                    }
                    is Signal.Ready -> if (cursor.ready(signal.id, signal.latest)) onResync()
                    is Signal.Item -> if (cursor.accept(signal.event.seq, onResync)) onEvent(signal.event)
                    is Signal.Resync -> { cursor.reset(signal.seq); onResync() }
                    is Signal.Ended -> {
                        val failure = signal.error as? RelayException
                        if (failure?.denied == true) { onUnauthorized(failure.upgrade); return@coroutineScope cancelSelf() }
                        rotated = signal.error == null && opened
                        break
                    }
                }
            }
            if (opened) wait = 1_000
            if (rotated) continue
            onLink(Link.Reconnecting)
            wakeUp.tryReceive()
            if (withTimeoutOrNull(retryDelay(wait, active())) { wakeUp.receive() } != null) wait = 1_000 else wait = (wait * 2).coerceAtMost(30_000)
        }
    }

    private fun cancelSelf() { job?.cancel() }

    /** 正常结束返回 null（满 1 MB 主动换一条流也算）；出错返回原因 */
    private suspend fun read(out: Channel<Signal>): Exception? {
        val buffer = StringBuilder()
        var received = 0
        val full = Channel<Unit>(Channel.CONFLATED)
        return try {
            coroutineScope {
                val stream = launch {
                    client.tunnel.stream("/remote/v1/events?since=${cursor.last}", client.authHeaders + ("accept" to "text/event-stream"),
                        onStart = { lastActivity = elapsed(); out.trySend(Signal.Started(it)) },
                        onText = { text ->
                            lastActivity = elapsed()
                            received += text.length
                            buffer.append(text)
                            var end = buffer.indexOf("\n\n")
                            while (end >= 0) {
                                parseBlock(buffer.substring(0, end))?.let(out::trySend)
                                buffer.delete(0, end + 2)
                                end = buffer.indexOf("\n\n")
                            }
                            if (received >= 1_000_000) full.trySend(Unit)
                        })
                    full.close()
                }
                if (full.receiveCatching().isSuccess) stream.cancel()
            }
            if (received >= 1_000_000) null else RelayException("事件流已结束")
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            error
        }
    }

    private fun parseBlock(block: String): Signal? {
        var name = "message"
        val data = StringBuilder()
        for (line in block.lineSequence()) {
            if (line.startsWith("event:")) name = line.substring(6).trim()
            else if (line.startsWith("data:")) data.append(line.substring(5).trim())
        }
        if (data.isEmpty()) return null
        return runCatching {
            if (name == "ready" || name == "resync") {
                val meta = AppJson.parseToJsonElement(data.toString()).jsonObject
                val seq = (meta["latestSeq"] as? JsonPrimitive)?.longOrNull ?: return null
                if (name == "ready") Signal.Ready(meta.str("streamId"), seq) else Signal.Resync(seq)
            }
            else Signal.Item(AppJson.decodeFromString<Envelope>(data.toString()))
        }.getOrNull()
    }
}

private val MESSAGE_CHANNELS = setOf("msg-add", "msg-update", "tool")
// 历史页里已经带着结果的频道：重连、重开时电脑会整段重放旧事件，序号不比历史新的都不能再用
private val PAGED_CHANNELS = MESSAGE_CHANNELS + "status"

/** 电脑端 api/refresh.ts 的对应：读历史期间到的实时事件先存着，历史回来后只补它没包含的那几条 */
class Refresh {
    private var snapshot: MutableList<Envelope>? = null
    private var history: HistoryRead? = null
    private var liveCursor: Pair<String, Long>? = null
    private var cursor: Pair<String, Long>? = null
    val ledger = ThreadLedger()

    fun reading(sid: String) = history?.sid == sid
    fun reset() { snapshot = null; history = null; cursor = null; liveCursor = null; ledger.reset() }

    fun beginSnapshot(): () -> List<Envelope>? {
        val events = mutableListOf<Envelope>()
        snapshot = events
        return { if (snapshot !== events) null else { snapshot = null; events } }
    }

    fun beginHistory(sid: String) = HistoryRead(sid).also { history = it }

    inner class HistoryRead(val sid: String) {
        internal val events = mutableListOf<Envelope>()

        operator fun invoke(seq: Long?, liveOnly: Boolean = false): List<Envelope>? {
            if (history !== this) return null
            history = null
            if (seq == null) return events
            // 流式页只有助手正文，不能用它的序号吞掉尚未收到的新增消息、工具或建议。
            if (!liveOnly) cursor = sid to seq
            liveCursor = sid to seq
            return events.filterNot { covered(it, sid) }
        }
    }

    private fun covered(e: Envelope, sid: String?): Boolean {
        if (e.channel !in PAGED_CHANNELS) return false
        val page = (if (e.channel == "msg-update") liveCursor else cursor) ?: return false
        return page.first == sid && e.seq <= page.second
    }

    // 电脑端对私密内容只广播「有变化」，不带正文，这时要重读历史而不是当数据用
    private fun needsRead(e: Envelope): Boolean {
        val p = e.body
        return when (e.channel) {
            "queue" -> p?.get("items") == null
            "todos" -> e.payload !is JsonArray
            "ui-deadline", "sessions-changed", "codex-badges-changed" -> true
            "session-title" -> p?.str("title").isNullOrBlank()
            "msg-add" -> p?.get("id") == null || p["role"] == null
            "msg-update" -> p?.get("id") == null || p["patch"] == null
            "tool" -> p?.get("msgId") == null || p["call"] == null
            else -> false
        }
    }

    fun accept(e: Envelope, sid: String?, invalidate: () -> Unit): Boolean {
        if (e.channel == "todos" && sid == null) return false
        if (covered(e, sid)) return false
        if (needsRead(e)) { invalidate(); return false }
        when (e.channel) {
            "session-title", "runners", "turn-settled", "session-seen" -> snapshot?.add(e)
        }
        val message = e.channel in MESSAGE_CHANNELS
        if (message) {
            val id = e.body?.str("id") ?: e.body?.str("msgId")
            if (!id.isNullOrBlank()) ledger.markLiveWrite(id)
        }
        history?.let { read -> if (read.sid == sid && (e.channel in PAGED_CHANNELS || e.channel == "state" || e.channel == "queue" || e.channel == "todos" || e.channel == "session-seen")) read.events += e }
        return true
    }
}

// 后台只补活动任务的计划。同会话合并，读到一半有新通知时丢弃旧结果再补一次。
internal class BackgroundPlans(private val scope: CoroutineScope) {
    private val pending = linkedSetOf<String>()
    private var reading: String? = null
    private var job: Job? = null

    fun forget(sid: String) {
        pending.remove(sid)
        if (reading == sid) reading = null
    }

    fun reset() {
        job?.cancel()
        job = null
        reading = null
        pending.clear()
    }

    fun request(sid: String, read: suspend (String) -> Plan?, apply: (String, List<Todo>) -> Unit) {
        pending.add(sid)
        if (job?.isActive == true) return
        job = scope.launch {
            delay(150)
            while (pending.isNotEmpty()) {
                val id = pending.first()
                pending.remove(id)
                reading = id
                val plan = try { read(id) } catch (_: RemoteException) { continue }
                if (coroutineContext[Job]?.isActive != true) return@launch
                if (reading == id && id !in pending) apply(id, plan?.takeUnless { it.stale }?.todos.orEmpty())
            }
            reading = null
        }
    }
}

// 翻页期间尾部可能仍在生成。只接上旧消息及其游标，不能拿旧页覆盖此刻的会话状态。
internal fun HistoryPage.prepend(before: String, older: HistoryPage): HistoryPage? {
    if (!hasMore || nextBefore != before || older.messages.isEmpty()) return null
    if (older.hasMore && (older.nextBefore.isNullOrBlank() || older.nextBefore == before)) return null
    val existing = messages.mapTo(HashSet()) { it.id }
    val prefix = older.messages.filter { existing.add(it.id) }
    if (prefix.isEmpty()) return null
    return copy(messages = prefix + messages, hasMore = older.hasMore, nextBefore = older.nextBefore)
}

/** 读历史期间到的增量由 beginHistory 交回重放，这里一律以快照为准；再保留实时内容就会加两遍 */
fun mergeTail(previous: HistoryPage, page: HistoryPage, ledger: ThreadLedger? = null): HistoryPage {
    if (page.liveOnly) {
        val live = page.messages.singleOrNull()?.takeIf { it.role == "assistant" } ?: return previous
        val at = previous.messages.indexOfLast { it.id == live.id }
        val messages = if (at < 0) previous.messages + live else {
            val old = previous.messages[at]
            val next = old.copy(text = live.text, thinking = live.thinking, model = live.model ?: old.model, provider = live.provider ?: old.provider)
            if (next == old) previous.messages else previous.messages.toMutableList().also { it[at] = next }
        }
        return previous.copy(messages = messages, messageSeq = page.messageSeq)
    }
    val first = page.messages.firstOrNull()
    // 位置 id 可被新分支复用；首条已换时，连它前面的旧分页也不能沿用。
    val overlap = if (page.hasMore && first != null) previous.messages.indexOfFirst {
        it.id == first.id && (it.entryId.isNullOrEmpty() || first.entryId.isNullOrEmpty() || it.entryId == first.entryId)
    } else -1
    val combined = if (overlap >= 0) previous.copy(messages = previous.messages.subList(0, overlap) + page.messages) else page
    if (ledger == null) return combined
    val reconciled = ledger.reconcileSnapshot(previous.messages, combined.messages, ledger.now())
    return combined.copy(messages = reconciled.messages)
}

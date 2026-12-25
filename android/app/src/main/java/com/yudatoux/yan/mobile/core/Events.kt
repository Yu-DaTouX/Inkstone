package com.yudatoux.yan.mobile.core

import android.os.SystemClock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull

enum class Link { Connecting, Open, Reconnecting }

/** 事件流：断了按 1、2、4…30 秒退避重连，65 秒没动静当断线处理。handler 都在 scope 的线程里按序调用 */
class EventStream(
    private val client: RemoteClient, private val scope: CoroutineScope,
    private val onEvent: (Envelope) -> Unit, private val onResync: () -> Unit, private val onLink: (Link) -> Unit, private val onUnauthorized: () -> Unit
) {
    private sealed interface Signal {
        class Started(val status: Int) : Signal
        class Item(val event: Envelope) : Signal
        class Resync(val seq: Long) : Signal
        class Ended(val error: Exception?) : Signal
    }

    private val wakeUp = Channel<Unit>(Channel.CONFLATED)
    private var lastSeq = 0L
    @Volatile private var lastActivity = SystemClock.elapsedRealtime()
    private var job: Job? = null

    fun start() { job = scope.launch { run() } }
    fun stop() { job?.cancel() }

    /** 回到前台或网络变化：正在等退避就立刻重试，太久没动静就重建隧道 */
    fun wake(force: Boolean = false) {
        wakeUp.trySend(Unit)
        if (force || SystemClock.elapsedRealtime() - lastActivity > 55_000) client.tunnel.reset()
    }

    private suspend fun run() = coroutineScope {
        launch {
            while (true) {
                delay(10_000)
                if (SystemClock.elapsedRealtime() - lastActivity > 65_000) { lastActivity = SystemClock.elapsedRealtime(); client.tunnel.reset() }
            }
        }
        var wait = 1_000L
        var rotated = false
        while (true) {
            if (!rotated) onLink(if (lastSeq > 0) Link.Reconnecting else Link.Connecting)
            rotated = false
            lastActivity = SystemClock.elapsedRealtime()
            val signals = Channel<Signal>(Channel.UNLIMITED)
            val reader = launch { signals.send(Signal.Ended(read(signals))) }
            var opened = false
            for (signal in signals) {
                when (signal) {
                    is Signal.Started -> {
                        if (signal.status == 401) { reader.cancel(); onUnauthorized(); return@coroutineScope cancelSelf() }
                        if (signal.status == 200) { opened = true; onLink(Link.Open) }
                    }
                    is Signal.Item -> if (signal.event.seq > lastSeq) { lastSeq = signal.event.seq; onEvent(signal.event) }
                    is Signal.Resync -> { lastSeq = signal.seq; onResync() }
                    is Signal.Ended -> {
                        if ((signal.error as? RelayException)?.denied == true) { onUnauthorized(); return@coroutineScope cancelSelf() }
                        rotated = signal.error == null && opened
                        break
                    }
                }
            }
            if (opened) wait = 1_000
            if (rotated) continue
            onLink(Link.Reconnecting)
            wakeUp.tryReceive()
            if (withTimeoutOrNull(wait) { wakeUp.receive() } != null) wait = 1_000 else wait = (wait * 2).coerceAtMost(30_000)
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
                    client.tunnel.stream("/remote/v1/events?since=$lastSeq", client.authHeaders + ("accept" to "text/event-stream"),
                        onStart = { lastActivity = SystemClock.elapsedRealtime(); out.trySend(Signal.Started(it)) },
                        onText = { text ->
                            lastActivity = SystemClock.elapsedRealtime()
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
        if (data.isEmpty() || name == "ready") return null
        return runCatching {
            if (name == "resync") Signal.Resync((AppJson.parseToJsonElement(data.toString()).jsonObject["latestSeq"] as JsonPrimitive).longOrNull ?: 0)
            else Signal.Item(AppJson.decodeFromString<Envelope>(data.toString()))
        }.getOrNull()
    }
}

private val MESSAGE_CHANNELS = setOf("msg-add", "msg-update", "tool")

/** 电脑端 api/refresh.ts 的对应：读历史期间到的实时事件先存着，历史回来后只补它没包含的那几条 */
class Refresh {
    private var snapshot: MutableList<Envelope>? = null
    private var history: Pair<String, MutableList<Envelope>>? = null
    private var cursor: Pair<String, Long>? = null

    fun reading(sid: String) = history?.first == sid
    fun reset() { snapshot = null; history = null; cursor = null }

    fun beginSnapshot(): () -> List<Envelope>? {
        val events = mutableListOf<Envelope>()
        snapshot = events
        return { if (snapshot !== events) null else { snapshot = null; events } }
    }

    fun beginHistory(sid: String): (Long?) -> List<Envelope>? {
        val mine = sid to mutableListOf<Envelope>()
        history = mine
        return { seq ->
            if (history !== mine) null else {
                history = null
                if (seq != null) cursor = sid to seq
                mine.second.filter { seq == null || it.channel !in MESSAGE_CHANNELS || it.seq > seq }
            }
        }
    }

    // 电脑端对私密内容只广播「有变化」，不带正文，这时要重读历史而不是当数据用
    private fun needsRead(e: Envelope): Boolean {
        val p = e.body
        return when (e.channel) {
            "queue" -> p?.get("items") == null
            "msg-add" -> p?.get("id") == null || p["role"] == null
            "msg-update" -> p?.get("id") == null || p["patch"] == null
            "tool" -> p?.get("msgId") == null || p["call"] == null
            else -> false
        }
    }

    fun accept(e: Envelope, sid: String?, invalidate: () -> Unit): Boolean {
        if (needsRead(e)) { invalidate(); return false }
        if (e.channel == "session-title" || e.channel == "runners") snapshot?.add(e)
        val message = e.channel in MESSAGE_CHANNELS
        cursor?.let { (id, seq) -> if (message && id == sid && e.seq <= seq) return false }
        history?.let { (id, events) -> if (id == sid && (message || e.channel == "state" || e.channel == "queue")) events += e }
        return true
    }
}

fun mergeTail(previous: HistoryPage, page: HistoryPage): HistoryPage {
    val first = page.messages.firstOrNull()
    val overlap = if (page.hasMore && first != null) previous.messages.indexOfFirst { it.id == first.id } else -1
    return if (overlap >= 0) previous.copy(messages = previous.messages.subList(0, overlap) + page.messages) else page
}

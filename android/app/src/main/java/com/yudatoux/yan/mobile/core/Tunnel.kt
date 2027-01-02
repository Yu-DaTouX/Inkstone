package com.yudatoux.yan.mobile.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.util.concurrent.TimeUnit

@Serializable
data class RelayConfig(val join: String? = null, val direct: List<String>? = null, val hostKey: String, val clientKey: String, val backups: List<String>? = null)

class RelayException(message: String, val denied: Boolean = false, val upgrade: Boolean = false, val downgrade: Boolean = false) : Exception(message)

internal suspend fun handshakeDeadline(timeoutMs: Long, race: suspend ((RelayException) -> Unit) -> Unit) {
    var denied: RelayException? = null
    try {
        withTimeout(timeoutMs) { race { denied = it } }
    } catch (timeout: TimeoutCancellationException) {
        currentCoroutineContext().ensureActive()
        throw denied ?: timeout
    }
}

internal fun RelayConfig.relayOrder(last: String?): List<String> =
    (listOfNotNull(join) + backupJoins(join, backups)).sortedBy { it != last }

// 在隧道的串行调度器上运行。每一跳从上一跳真正启动时计时，提前失败则立即放行。
internal suspend fun raceRoutes(
    direct: List<String>, relays: List<String>, headStart: Boolean, result: CompletableDeferred<Unit>,
    dial: suspend (String, Boolean, () -> Unit) -> Unit
) = coroutineScope {
    val routes = direct + relays
    if (routes.isEmpty()) throw RelayException("没有可用的电脑地址")
    val started = List(relays.size) { CompletableDeferred<Unit>() }
    val failed = List(relays.size) { CompletableDeferred<Unit>() }
    val directFailed = CompletableDeferred<Unit>()
    var locals = direct.size
    var left = routes.size
    var claimed = false
    val jobs = mutableListOf<Job>()
    routes.forEachIndexed { index, url ->
        jobs += launch {
            val relay = index - direct.size
            if (relay == 0 && direct.isNotEmpty() && headStart) {
                withTimeoutOrNull(250) { directFailed.await() }
            } else if (relay > 0) {
                started[relay - 1].await()
                withTimeoutOrNull(3000) { failed[relay - 1].await() }
            }
            if (claimed || result.isCompleted) return@launch
            if (relay >= 0) started[relay].complete(Unit)
            try {
                dial(url, relay < 0) {
                    if (claimed || result.isCompleted) throw CancellationException()
                    claimed = true
                    jobs.forEachIndexed { i, job -> if (i != index) job.cancel() }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (claimed || (e is RelayException && (e.denied || e.downgrade)) || --left == 0) {
                    result.completeExceptionally(e)
                } else if (relay >= 0) failed[relay].complete(Unit)
                else if (--locals == 0) directFailed.complete(Unit)
            }
        }
    }
    try { result.await() } finally { jobs.forEach { it.cancel() } }
}

internal class BinaryChunks {
    private val parts = ArrayList<ByteArray>()
    private var size = 0
    fun append(data: ByteArray) {
        if (data.isEmpty()) return
        size = Math.addExact(size, data.size)
        parts.add(data)
    }

    fun finish(): ByteArray? {
        if (parts.isEmpty()) return null
        if (parts.size == 1) return parts[0]
        val bytes = ByteArray(size)
        var offset = 0
        for (part in parts) {
            part.copyInto(bytes, offset)
            offset += part.size
        }
        return bytes
    }
}

class TunnelResponse(val status: Int, val headers: Map<String, String>, private val textBody: String?, private val rawBody: ByteArray?) {
    val text: String get() = textBody ?: rawBody?.decodeToString().orEmpty()
    val bytes: ByteArray get() = rawBody ?: textBody.orEmpty().toByteArray()
}

fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

private const val DISCONNECTED = "与电脑的连接断开了"
private const val UPGRADE = "电脑和这台手机上的砚版本不一致：请把两边都更新到最新版，再在电脑上重新生成二维码配对"

/** 电脑端 src/shared/remote-tunnel-client.ts 的 Kotlin 对应。全部状态只在 ctx（单线程）里读写 */
class Tunnel(val config: RelayConfig, private val deviceName: String) {
    private val ctx = Dispatchers.Default.limitedParallelism(1)
    private val scope = CoroutineScope(SupervisorJob() + ctx)

    private sealed interface Event {
        data object Open : Event
        class Text(val text: String) : Event
        class Closed(val code: Int) : Event
    }

    private class Socket(url: String) : WebSocketListener() {
        val events = Channel<Event>(Channel.UNLIMITED)
        val ws: WebSocket = http.newWebSocket(Request.Builder().url(url).build(), this)
        override fun onOpen(webSocket: WebSocket, response: Response) { events.trySend(Event.Open) }
        override fun onMessage(webSocket: WebSocket, text: String) { events.trySend(Event.Text(text)) }
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null); events.trySend(Event.Closed(code)) }
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { events.trySend(Event.Closed(code)) }
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { events.trySend(Event.Closed(1006)) }
    }

    private class Pending(val onStart: ((Int) -> Unit)?, val onText: ((String) -> Unit)?) {
        val done = CompletableDeferred<TunnelResponse>()
        var status = 502
        var headers = emptyMap<String, String>()
        val texts = StringBuilder()
        val bytes = BinaryChunks()
        // 流式正文按字节来时，一个汉字可能被切在两块之间
        private val decoder = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPLACE)
        private var rest = ByteArray(0)
        fun decode(chunk: ByteArray): String {
            val input = ByteBuffer.wrap(rest + chunk)
            val out = CharBuffer.allocate(input.remaining() + 1)
            decoder.decode(input, out, false)
            rest = ByteArray(input.remaining()).also(input::get)
            return out.flip().toString()
        }
    }

    private var socket: Socket? = null
    private var channel: SealedChannel? = null
    private var ready: Deferred<Unit>? = null
    private var seq = 0
    // 断开重连会让旧的握手作废；旧握手收尾时不能把新连接一起拆掉
    private var generation = 0
    private val pending = HashMap<String, Pending>()

    @Volatile var via: String? = null
        private set

    private var probe: Job? = null
    private var handshakeResult: CompletableDeferred<Unit>? = null
    private var preferRelayUntil = 0L
    private var lastRelay: String? = null

    fun probe(networkChanged: Boolean, timeoutMs: Long) {
        scope.launch {
            if (networkChanged) preferRelayUntil = 0
            val current = socket ?: return@launch
            val crypto = channel ?: return@launch
            if (probe != null) return@launch
            probe = launch {
                delay(timeoutMs)
                if (socket === current) teardown(RelayException(DISCONNECTED))
            }
            if (!current.ws.send(crypto.seal("""{"t":"ping"}"""))) teardown(RelayException(DISCONNECTED))
        }
    }

    // 同一条连接的 socket、密钥和计数器一起胜出，不能让先打开但握手悬挂的地址占住隧道。
    private suspend fun race(pairCode: String?, mine: Int, report: (RelayException) -> Unit) = coroutineScope {
        val direct = config.direct.orEmpty().distinct()
        val relays = config.relayOrder(lastRelay)
        val result = CompletableDeferred<Unit>()
        handshakeResult = result
        try {
            raceRoutes(direct, relays, System.nanoTime() >= preferRelayUntil, result) { url, local, claim ->
                if (mine != generation) throw RelayException(DISCONNECTED)
                var candidate: Socket? = null
                try {
                    val s = Socket(url)
                    candidate = s
                    expectOpen(s)
                    val crypto = handshake(s, pairCode) {
                        if (mine != generation) throw RelayException(DISCONNECTED)
                        claim()
                    }
                    if (!result.isCompleted && mine == generation) {
                        socket = s
                        channel = crypto
                        if (!local) lastRelay = url
                        via = if (local) "direct" else "relay"
                        preferRelayUntil = if (local) 0 else System.nanoTime() + TimeUnit.MINUTES.toNanos(1)
                        result.complete(Unit)
                    }
                } finally {
                    if (socket !== candidate) candidate?.ws?.cancel()
                }
            }
        } catch (error: RelayException) {
            if (error.denied) report(error)
            throw error
        } finally {
            if (handshakeResult === result) handshakeResult = null
        }
    }

    // reset 仍可重连；切电脑后旧请求持有的实例不能再建立连接。
    @Volatile private var dropped = false

    suspend fun connect(pairCode: String? = null) {
        val attempt = withContext(ctx) {
            if (dropped) throw RelayException(DISCONNECTED)
            ready ?: run {
                val mine = ++generation
                scope.async { open(pairCode, mine) }.also { ready = it }
            }
        }
        attempt.await()
    }

    private suspend fun open(pairCode: String?, mine: Int) {
        try {
            if (generation != mine) throw RelayException(DISCONNECTED)
            handshakeDeadline(18_000) { report -> race(pairCode, mine, report) }
            val active = socket?.takeIf { generation == mine } ?: throw RelayException(DISCONNECTED)
            scope.launch { read(active) }
        } catch (error: Throwable) {
            val shown = when (error) {
                is RelayException -> error
                is TimeoutCancellationException -> RelayException("连接电脑超时：请确认电脑上的砚在运行")
                is CancellationException -> RelayException(DISCONNECTED)
                else -> RelayException(error.message ?: "无法建立加密连接")
            }
            if (generation == mine) teardown(shown)
            throw shown
        }
    }

    private suspend fun expectOpen(s: Socket) {
        when (val event = s.events.receive()) {
            is Event.Open -> Unit
            is Event.Closed -> throw closed(event.code, handshake = true)
            is Event.Text -> throw RelayException("电脑的握手消息不对")
        }
    }

    private suspend fun nextText(s: Socket): String = when (val event = s.events.receive()) {
        is Event.Text -> event.text
        is Event.Closed -> throw closed(event.code, handshake = true)
        is Event.Open -> nextText(s)
    }

    internal fun closed(code: Int, handshake: Boolean): RelayException = when {
        handshake && (code == 4426 || code == 4400) -> RelayException(UPGRADE, denied = true, upgrade = true)
        code == 4029 -> RelayException("中继房间已满")
        code == 4004 -> RelayException("电脑不在线：请确认电脑开机、砚在运行并开启了中继接入")
        handshake && code == 1006 -> RelayException("连不上中继服务器：请检查网络或中继地址")
        else -> RelayException(DISCONNECTED)
    }

    private suspend fun handshake(s: Socket, pairCode: String?, claim: () -> Unit): SealedChannel {
        val clientSecret = config.clientKey.fromB64u()
        val ephSecret = Crypto.randomBytes(KEY_BYTES)
        val host = config.hostKey.fromB64u().b64u()
        val kem = RelayOffer().use { offer ->
            if (!s.ws.send(buildJsonObject {
                put("pq", offer.publicKey.b64u())
                put("t", "hi"); put("v", RELAY_VERSION); put("x", 2); put("bin", 1); put("z", 1)
                put("c", Crypto.publicKey(clientSecret).b64u()); put("e", Crypto.publicKey(ephSecret).b64u())
            }.toString())) throw RelayException(DISCONNECTED)
            val text = nextText(s)
            if (text.length > 4096) throw RelayException("电脑的握手消息过长")
            val hi = AppJson.parseToJsonElement(text).jsonObject
            if (hi.str("t") == "upgrade") throw RelayException(UPGRADE, denied = true, upgrade = true)
            val hostEph = hi.str("e").takeIf { hi.str("t") == "hi" } ?: throw RelayException("电脑的握手消息不对")
            val hybrid = if ("pq" in hi) offer.receive(hi.str("pq") ?: throw RelayException("ML-KEM 密文格式不对")) else null
            if (hybrid == null && pinned(host)) throw downgradeError()
            val keys = Crypto.clientKeys(clientSecret, ephSecret, host.fromB64u(), hostEph.fromB64u(), hybrid)
            hybrid?.sharedSecret?.fill(0)
            SealedChannel(keys) to (hybrid != null)
        }
        val (sealed, hybrid) = kem
        if (pairCode != null) claim()
        if (!s.ws.send(sealed.seal(buildJsonObject {
            put("t", "auth"); put("pq", 1); put("name", deviceName); if (pairCode != null) put("pair", pairCode)
        }.toString()))) throw RelayException(DISCONNECTED)
        val answer = RelayFrames.decode(sealed.openBytes(nextText(s))).header
        when (answer.str("t")) {
            "welcome" -> {
                if (hybrid) {
                    if (answer["pq"] != JsonPrimitive(1)) throw downgradeError()
                    pin(host)
                } else if ("pq" in answer || pinned(host)) throw downgradeError()
                return sealed
            }
            "denied" -> {
                val replaced = Crypto.verifyPairingReplacedProof(answer.str("replacedProof"), clientSecret, config.hostKey.fromB64u())
                val fallback = if (replaced) "这台设备的配对已被电脑撤销或替换，请重新扫码配对" else "电脑拒绝了连接"
                throw RelayException(answer.str("reason") ?: fallback, denied = true)
            }
            else -> throw RelayException("电脑的回应不对")
        }
    }

    private suspend fun read(s: Socket) {
        try {
            for (event in s.events) {
                if (socket !== s) return
                when (event) {
                    is Event.Text -> {
                        val decoded = RelayFrames.decode(channel!!.openBytes(event.text))
                        frame(decoded.header, decoded.bytes)
                    }
                    is Event.Closed -> throw closed(event.code, handshake = false)
                    is Event.Open -> Unit
                }
            }
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            if (socket === s) teardown(error as? RelayException ?: RelayException(error.message ?: DISCONNECTED))
        }
    }

    private fun frame(msg: JsonObject, binaryBody: ByteArray? = null) {
        probe?.cancel()
        probe = null
        val id = msg.str("id") ?: return
        val p = pending[id] ?: return
        when (msg.str("t")) {
            "res" -> {
                p.status = (msg["status"] as? JsonPrimitive)?.intOrNull ?: 502
                p.headers = (msg["headers"] as? JsonObject)?.mapValues { (it.value as? JsonPrimitive)?.contentOrNull.orEmpty() }.orEmpty()
                p.onStart?.invoke(p.status)
                if (pending[id] !== p || (msg["stream"] as? JsonPrimitive)?.contentOrNull == "true") return
                pending.remove(id)
                p.done.complete(TunnelResponse(p.status, p.headers, msg.str("text"), binaryBody ?: msg.str("body")?.fromB64()))
            }
            "chunk" -> {
                val text = msg.str("text")
                val data = msg.str("data")?.fromB64()
                when {
                    p.onText != null -> (text ?: data?.let(p::decode))?.takeIf { it.isNotEmpty() }?.let(p.onText)
                    text != null -> p.texts.append(text)
                    data != null -> p.bytes.append(data)
                }
            }
            "end" -> {
                pending.remove(id)
                val error = msg.str("error")
                if (error != null) p.done.completeExceptionally(RelayException(error))
                else {
                    val bytes = p.bytes.finish()
                    p.done.complete(TunnelResponse(p.status, p.headers, if (bytes == null) p.texts.toString() else null, bytes))
                }
            }
        }
    }

    private fun teardown(error: RelayException) {
        generation++
        handshakeResult?.completeExceptionally(error)
        handshakeResult = null
        probe?.cancel()
        probe = null
        via = null
        val old = socket
        socket = null
        channel = null
        ready = null
        old?.ws?.cancel()
        val waiting = pending.values.toList()
        pending.clear()
        waiting.forEach { it.done.completeExceptionally(error) }
    }

    /** 封帧和发送之间不能挂起：计数必须和发出的顺序一致 */
    private suspend fun send(frame: JsonObject) {
        connect()
        withContext(ctx) {
            val s = socket
            val c = channel
            if (s == null || c == null || frame.str("id") !in pending || !s.ws.send(c.seal(frame.toString()))) throw RelayException(DISCONNECTED)
        }
    }

    private suspend fun abort(id: String) = withContext(NonCancellable + ctx) {
        if (pending.remove(id) == null) return@withContext
        val c = channel ?: return@withContext
        socket?.ws?.send(c.seal(buildJsonObject { put("t", "abort"); put("id", id) }.toString()))
    }

    private suspend fun <T> registered(prefix: String, p: Pending, run: suspend (String) -> T): T {
        var registeredId: String? = null
        try {
            // 返回调用方调度器时可能已取消，登记和记录清理标识必须在同一个上下文完成。
            val id = withContext(ctx) {
                "$prefix${++seq}".also { registeredId = it; pending[it] = p }
            }
            return run(id)
        } finally {
            registeredId?.let { abort(it) }
        }
    }

    private fun JsonObjectBuilder.request(id: String, method: String, path: String, headers: Map<String, String>) {
        put("t", "req"); put("id", id); put("method", method); put("path", path)
        putJsonObject("headers") { headers.forEach { (k, v) -> put(k, v) } }
    }

    suspend fun request(method: String, path: String, headers: Map<String, String>, body: String? = null, timeoutMs: Long = 20_000): TunnelResponse {
        val p = Pending(null, null)
        return registered("w", p) { id ->
            try {
                withTimeout(timeoutMs) {
                    send(buildJsonObject { request(id, method, path, headers); if (body != null) put("text", body) })
                    p.done.await()
                }
            } catch (error: TimeoutCancellationException) {
                throw RelayException("请求超时：请确认电脑上的砚在运行")
            }
        }
    }

    /** 一直挂起到流结束；取消协程就是停止订阅。回调都在隧道线程里按序触发 */
    suspend fun stream(path: String, headers: Map<String, String>, onStart: (Int) -> Unit, onText: (String) -> Unit) {
        val p = Pending(onStart, onText)
        registered("s", p) { id ->
            send(buildJsonObject { request(id, "GET", path, headers) })
            p.done.await()
        }
    }

    fun reset() { scope.launch { teardown(RelayException(DISCONNECTED)) } }

    companion object {
        internal var pinned: (String) -> Boolean = { false }
        internal var pin: (String) -> Unit = {}
        private fun downgradeError() = RelayException("混合加密握手缺失或不匹配。请更新电脑端并检查中继，已拒绝降级。", downgrade = true)
        private val http = OkHttpClient.Builder().connectTimeout(12, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS).build()
        private val shared = HashMap<RelayConfig, Tunnel>()

        @Synchronized fun of(config: RelayConfig, deviceName: String): Tunnel = shared.getOrPut(config) { Tunnel(config, deviceName) }
        @Synchronized fun drop(config: RelayConfig) { shared.remove(config)?.let { it.dropped = true; it.reset() } }
    }
}

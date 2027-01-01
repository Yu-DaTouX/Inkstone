package com.yudatoux.yan.mobile.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import java.net.URLEncoder

const val PROTOCOL_VERSION = "3"
private const val IDEMPOTENCY_TTL_MS = 10 * 60_000L

/** status 0 表示没收到电脑的答复，操作可能已经生效，也可能没有 */
class RemoteException(val status: Int, message: String, val code: String? = null) : Exception(message)

internal fun newKey() = "a-${System.currentTimeMillis().toString(36)}-${Crypto.randomBytes(12).b64u()}"

private suspend fun post(tunnel: Tunnel, path: String, token: String?, body: JsonObject, key: String? = null, timeoutMs: Long = 20_000): JsonObject = withContext(Dispatchers.Default) {
    val headers = buildMap {
        put("accept", "application/json"); put("x-yan-remote-version", PROTOCOL_VERSION); put("content-type", "application/json")
        if (token != null) put("authorization", "Bearer $token")
        if (key != null) put("idempotency-key", key)
    }
    val res = try {
        tunnel.request("POST", path, headers, body.toString(), timeoutMs)
    } catch (error: CancellationException) {
        throw error
    } catch (error: Exception) {
        if (error is RelayException && error.denied) throw RemoteException(401, error.message!!, "relay_denied")
        throw RemoteException(0, error.message ?: "连不上电脑，请检查网络与电脑端运行状态")
    }
    val json = runCatching { AppJson.parseToJsonElement(res.text).jsonObject }.getOrDefault(JsonObject(emptyMap()))
    if (res.status == 404 && json.str("code") == "unknown_action") throw RemoteException(404, "电脑上的砚版本较旧，请先在电脑上更新砚", "version_mismatch")
    if (res.status !in 200..299 || json["ok"]?.toString() == "false") {
        throw RemoteException(res.status, json.str("error") ?: "请求失败（${res.status}）", json.str("code"))
    }
    json
}

suspend fun pair(pairing: Pairing, deviceName: String): Connection {
    val tunnel = Tunnel.of(pairing.config, deviceName)
    try {
        try { tunnel.connect(pairing.relayCode) } catch (error: RelayException) { throw RemoteException(0, error.message!!) }
        val json = post(tunnel, "/remote/v1/pair", null, buildJsonObject { put("code", pairing.code); put("deviceName", deviceName) })
        val result = AppJson.decodeFromJsonElement<PairResult>(json)
        return Connection(
            id = "${pairing.config.hostKey.take(12)}-${result.deviceId}", relay = pairing.config, token = result.token, deviceId = result.deviceId,
            computerName = result.computer?.name?.ifBlank { null } ?: pairing.computerName, deviceName = result.device?.name?.ifBlank { null } ?: deviceName,
            fingerprint = pairing.fingerprint, pairedAt = System.currentTimeMillis().toDouble()
        )
    } catch (error: Exception) {
        Tunnel.drop(pairing.config)
        throw error
    }
}

class RemoteClient(val connection: Connection) {
    val tunnel = Tunnel.of(connection.relay, connection.deviceName.ifBlank { "Android" })
    val authHeaders = mapOf("authorization" to "Bearer ${connection.token}", "x-yan-remote-version" to PROTOCOL_VERSION)

    // 发出去没收到答复时，同样的内容再发一次要用同一个幂等键，否则电脑会当成两条消息
    private class Intent(val content: JsonObject, val key: String, val at: Long)
    private val intents = HashMap<String, Intent>()

    private suspend fun once(action: String, args: JsonObject, timeoutMs: Long = 20_000): JsonElement? {
        val now = System.currentTimeMillis()
        val intent = synchronized(intents) {
            intents[action]?.takeIf { it.content == args && now - it.at < IDEMPOTENCY_TTL_MS } ?: Intent(args, newKey(), now).also { intents[action] = it }
        }
        var uncertain = false
        try {
            return call(action, args, intent.key, timeoutMs)
        } catch (error: RemoteException) {
            uncertain = error.status == 0
            throw error
        } catch (error: CancellationException) {
            uncertain = true
            throw error
        } finally {
            if (!uncertain) synchronized(intents) { if (intents[action] === intent) intents.remove(action) }
        }
    }

    private suspend fun call(action: String, args: JsonObject, key: String? = null, timeoutMs: Long = 20_000): JsonElement? =
        post(tunnel, "/remote/v1/call/$action", connection.token, args, key, timeoutMs)["data"]

    private suspend inline fun <reified T> read(action: String, crossinline args: JsonObjectBuilder.() -> Unit = {}): T {
        val data = call(action, buildJsonObject { args() }) ?: JsonObject(emptyMap())
        return withContext(Dispatchers.Default) {
            try { AppJson.decodeFromJsonElement<T>(data) } catch (error: IllegalArgumentException) { throw RemoteException(200, "电脑返回的内容读不懂，请把两边都更新到最新版") }
        }
    }

    private suspend fun act(action: String, timeoutMs: Long = 20_000, args: JsonObjectBuilder.() -> Unit): JsonElement? =
        call(action, buildJsonObject(args), newKey(), timeoutMs)

    suspend fun snapshot(): Snapshot = read("status")
    suspend fun plan(sid: String): Plan? = read<HistoryPage>("session.history") {
        put("sessionId", sid); put("limit", 1); put("planOnly", true)
    }.plan
    suspend fun history(sid: String, limit: Int, before: String? = null, liveOnly: Boolean = false, outlineOnly: Boolean = false): HistoryPage =
        read("session.history") {
            put("sessionId", sid); put("limit", limit)
            if (before != null) {
                put("before", before)
                if (outlineOnly) put("outlineOnly", true)
            } else if (liveOnly) put("liveOnly", true)
        }
    suspend fun markSeen(sid: String, runs: List<String>) {
        call("session.seen", buildJsonObject {
            put("sessionId", sid)
            put("runIds", kotlinx.serialization.json.JsonArray(runs.map { kotlinx.serialization.json.JsonPrimitive(it) }))
        })
    }

    suspend fun questions(): Questions = read("questions")
    suspend fun models(sid: String?): ModelsInfo = read("session.models") {
        if (sid == null) put("draft", true) else put("sessionId", sid)
    }
    suspend fun insight(sid: String): Insight = read("session.insight") { put("sessionId", sid) }
    suspend fun diff(sid: String): SessionDiff = read("session.diff") { put("sessionId", sid) }
    suspend fun subagents(sid: String): Subagents = read("session.subagents") { put("sessionId", sid) }
    suspend fun subagentHistory(sid: String, run: String, before: String? = null): HistoryPage =
        read("subagent.history") {
            put("sessionId", sid); put("runId", run); put("limit", 80)
            if (before != null) put("before", before)
        }
    suspend fun subagentPatch(sid: String, run: String): Patch = read("subagent.patch") { put("sessionId", sid); put("runId", run) }
    suspend fun jobs(sid: String): Jobs = read("session.jobs") { put("sessionId", sid) }
    suspend fun workflows(sid: String): Workflows = read("session.workflows") { put("sessionId", sid) }
    suspend fun branches(sid: String): Branches = read("session.branches") { put("sessionId", sid) }
    suspend fun quota(): Quota = read("quota")
    suspend fun usage(): Usage = read("usage") { put("range", "7d") }
    suspend fun search(q: String): SearchResult = read("search") { put("q", q) }
    suspend fun preferences(): JsonObject = read("preferences.get")

    suspend fun setPreference(change: JsonObject): JsonObject = call("preferences.set", change, newKey()) as? JsonObject ?: JsonObject(emptyMap())
    suspend fun select(sid: String) { call("session.select", buildJsonObject { put("sessionId", sid) }) }
    suspend fun newSession(projectId: String?): String? =
        (once("session.new", buildJsonObject { if (projectId != null) put("projectId", projectId) }) as? JsonObject)?.str("sessionId")
    internal suspend fun receipt(intent: SendIntent): String = try {
        (call("session.receipt", buildJsonObject { put("key", intent.key) }) as? JsonObject)?.str("state")
            ?: throw RemoteException(409, "未取得发送回执，请先核对会话")
    } catch (e: RemoteException) {
        if (e.status == 404 && System.currentTimeMillis() - intent.at in 0 until IDEMPOTENCY_TTL_MS) "legacy" else throw e
    }

    suspend fun send(sid: String, text: String, images: List<ImageInput>, mode: String?, taskId: String?, key: String) {
        call("session.send", buildJsonObject {
            put("sessionId", sid); put("text", text)
            if (images.isNotEmpty()) putJsonArray("images") { images.forEach { addJsonObject { put("mimeType", it.mimeType); put("data", it.data) } } }
            if (mode != null) put("mode", mode)
            if (taskId != null) put("taskId", taskId)
        }, key, if (images.isEmpty()) 25_000 else 60_000)
    }
    suspend fun abort(runId: String, taskId: String?) = act("run.abort") { put("runId", runId); if (taskId != null) put("taskId", taskId) }
    suspend fun rename(sid: String, name: String) = act("session.rename") { put("sessionId", sid); put("name", name) }
    suspend fun cancelQuotaResume(sid: String, at: Long) = act("session.flags") { put("sessionId", sid); put("cancelQuotaResume", at) }
    suspend fun pin(sid: String, on: Boolean) = act("session.flags") { put("sessionId", sid); put("pinned", on) }
    suspend fun archive(sid: String, on: Boolean) = act("session.flags") { put("sessionId", sid); put("archived", on) }
    suspend fun delete(sid: String) = act("session.delete") { put("sessionId", sid); put("confirm", true) }
    suspend fun compact(sid: String) = act("session.compact", 180_000) { put("sessionId", sid) }
    suspend fun switchBranch(sid: String, branch: String) = act("session.branch") { put("sessionId", sid); put("branch", branch) }
    suspend fun setModel(sid: String, m: Model) = act("session.model") { put("sessionId", sid); put("provider", m.provider); put("modelId", m.id) }
    suspend fun setSpeed(sid: String, m: Model, speed: String) = act("session.speed") { put("sessionId", sid); put("provider", m.provider); put("modelId", m.id); put("speed", speed) }
    suspend fun setThinking(sid: String, level: String) = act("session.thinking") { put("sessionId", sid); put("level", level) }
    suspend fun queueOp(sid: String, op: String, item: QueueItem) = act("session.queue") {
        put("sessionId", sid); putJsonObject("op") { put("op", op); put("id", item.id); put("expect", item.digest.orEmpty()) }
    }
    suspend fun stopSubagent(sid: String, run: String) = act("subagent.stop") { put("sessionId", sid); put("runId", run) }
    suspend fun reviewSubagent(sid: String, run: String, action: String) = act("subagent.review", 60_000) { put("sessionId", sid); put("runId", run); put("action", action); put("confirm", true) }
    suspend fun stopJob(sid: String, job: String) = act("job.stop") { put("sessionId", sid); put("jobId", job) }
    suspend fun workflow(sid: String, id: String, action: String) = act("workflow.control") { put("sessionId", sid); put("workflowId", id); put("action", action) }
    suspend fun answer(q: Question, answer: JsonObject) = act("question.answer") { put("questionId", q.id); put("answer", answer) }
    suspend fun approve(q: Question, yes: Boolean, wholeSession: Boolean) = act("question.approval") {
        put("questionId", q.id); put("sessionId", q.sessionId); put("runId", q.runId); put("digest", q.approvalDigest.orEmpty()); put("confirmed", yes)
        if (wholeSession) put("scope", "session")
    }
    suspend fun protectedAnswer(q: Question, reply: JsonObjectBuilder.() -> Unit) = act("question.protected") {
        put("questionId", q.id); put("sessionId", q.sessionId); put("runId", q.runId); put("digest", q.approvalDigest.orEmpty()); reply()
    }
    suspend fun revokeSelf() { call("device.revoke", JsonObject(emptyMap())) }

    private fun enc(part: String) = URLEncoder.encode(part, "UTF-8").replace("+", "%20")
    private suspend fun file(path: String, what: String): TunnelResponse = withContext(Dispatchers.Default) {
        val res = try { tunnel.request("GET", path, authHeaders, null, 60_000) } catch (error: RelayException) { throw RemoteException(0, error.message!!) }
        if (res.status != 200) throw RemoteException(res.status, "读取${what}失败")
        res
    }
    suspend fun image(sid: String, messageId: String, index: Int): ByteArray = file("/remote/v1/sessions/${enc(sid)}/images/${enc(messageId)}/$index", "图片").bytes
    suspend fun artifact(sid: String, id: String): TunnelResponse = file("/remote/v1/sessions/${enc(sid)}/artifacts/${enc(id)}", "成果")
}

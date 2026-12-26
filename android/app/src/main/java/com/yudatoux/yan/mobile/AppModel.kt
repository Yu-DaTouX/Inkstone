package com.yudatoux.yan.mobile

import android.app.Application
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.yudatoux.yan.mobile.core.*
import com.yudatoux.yan.mobile.data.LegacyPairing
import com.yudatoux.yan.mobile.data.Store
import com.yudatoux.yan.mobile.data.SendJournal
import com.yudatoux.yan.mobile.data.ReadingCache
import com.yudatoux.yan.mobile.data.ReadingPoint
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put

data class Draft(val text: String = "", val images: List<ImageInput> = emptyList(), val sending: Boolean = false,
    val unconfirmed: String? = null, val needsImage: Boolean = false)

internal fun MutableMap<String, Draft>.moveSending(from: String, to: String, sent: Draft) {
    this[to] = (remove(from) ?: sent).copy(sending = true)
}

/** 整个 App 的状态，进程内只有一份：界面和后台保持连接的服务看的是同一个。全部在主线程读写 */
class AppModel(private val app: Application) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val store = Store(app)
    private val journal = SendJournal(store)
    private val cache = ReadingCache(store)
    private var selection = 0
    private var liveIndex = false
    private var disconnected = false
    private var livePage = false
    private var recovery: Job? = null
    var cached by mutableStateOf(false); private set
    var point by mutableStateOf<ReadingPoint?>(null); private set
    var pointReady by mutableStateOf(false); private set

    var booting by mutableStateOf(true); private set
    var connections by mutableStateOf(emptyList<Connection>()); private set
    var client by mutableStateOf<RemoteClient?>(null); private set
    var link by mutableStateOf(Link.Connecting); private set
    var stalled by mutableStateOf(false); private set
    var unauthorized by mutableStateOf(false); private set
    var error by mutableStateOf("")
    var pairing by mutableStateOf(false)

    var sessions by mutableStateOf(emptyList<SessionItem>()); private set
    var projects by mutableStateOf(emptyList<Project>()); private set
    var runners by mutableStateOf(emptyList<Runner>()); private set
    var questions by mutableStateOf(emptyList<Question>()); private set
    var sessionId by mutableStateOf<String?>(null); private set
    var history by mutableStateOf(HistoryPage()); private set
    var loadingHistory by mutableStateOf(false); private set
    var loadingMore by mutableStateOf(false); private set
    var sessionState by mutableStateOf<SessionState?>(null); private set
    var queue by mutableStateOf<Queue?>(null); private set
    var models by mutableStateOf(ModelsInfo()); private set
    var changing by mutableStateOf(false); private set
    var compacting by mutableStateOf<String?>(null); private set
    val drafts = mutableStateMapOf<String, Draft>()

    var theme by mutableStateOf(store.theme); private set
    var grouped by mutableStateOf(store.grouped); private set
    var keepAlive by mutableStateOf(store.keepAlive); private set
    /** 双栏时左栏宽度（dp）；null 是没拖过，按屏宽取默认 */
    var sideWidth by mutableStateOf(store.sideWidth); private set
    fun dragSide(value: Float) { sideWidth = value }
    fun saveSide(value: Float?) { sideWidth = value; store.sideWidth = value }
    var foreground by mutableStateOf(false); private set
    var unreadRuns by mutableStateOf(emptyList<String>()); private set

    private var stream: EventStream? = null
    private val refresh = Refresh()
    private var questionVersion = 0
    private var pendingRead: Job? = null
    private var stallTimer: Job? = null
    private var known: Set<String>? = null

    val connection get() = client?.connection
    val session get() = sessions.find { it.id == sessionId }
    val runner get() = runners.find { it.sessionId == sessionId && it.running }
    val running get() = runner != null || sessionState?.isStreaming == true || sessionState?.isAgentRunning == true
    val here get() = questions.filter { it.sessionId == null || it.sessionId == sessionId }
    val elsewhere get() = questions.filter { it.sessionId != null && it.sessionId != sessionId }

    fun projectName(s: SessionItem?): String = s?.projectId?.let { id -> projects.find { it.id == id }?.name?.ifBlank { null } } ?: s?.cwdName.orEmpty()

    private var pairingsLoaded = false

    fun boot() {
        scope.launch {
            connections = withContext(Dispatchers.IO) { store.loadConnections() } ?: run {
                booting = false
                KeepAliveService.sync(app, this@AppModel)
                return@launch
            }
            pairingsLoaded = true
            if (LegacyPairing.needed(app, store)) {
                val found = LegacyPairing.read(app)
                // 读超时（found == null）下次启动再试
                if (found != null) {
                    if (connections.isEmpty() && found.connections.isNotEmpty()) {
                        withContext(Dispatchers.IO) { store.saveConnections(found.connections) }
                        connections = found.connections
                        store.activeId = found.activeId
                        found.theme?.let(::changeTheme)
                    }
                    store.legacyStep = 1
                }
            }
            open(connections.find { it.id == store.activeId } ?: connections.firstOrNull())
            booting = false
            wanted?.let { (owner, sid) -> openFromNotice(owner, sid) }
            wanted = null
        }
    }

    // ---------- 连接 ----------

    private fun open(next: Connection?) {
        stream?.stop()
        stream = null
        liveIndex = false
        disconnected = false
        refresh.reset()
        val old = client?.connection
        if (old != null && old.id != next?.id) Tunnel.drop(old.relay)
        sessions = emptyList(); projects = emptyList(); runners = emptyList(); questions = emptyList(); known = null
        unauthorized = false; error = ""; link = Link.Connecting
        client = next?.let(::RemoteClient)
        setSession(null)
        val c = client ?: return KeepAliveService.sync(app, this)
        val initial = selection
        scope.launch {
            val (index, last) = cache.directory(c.connection.id) ?: return@launch
            if (!current(c) || liveIndex || unauthorized) return@launch
            if (index != null) { sessions = index.sessions; projects = index.projects }
            if (initial == selection && last != null && sessions.any { it.id == last }) setSession(last)
        }
        stream = EventStream(c, scope, ::onEvent, onResync = { refresh.reset(); loadSnapshot() }, onLink = ::onLink, onUnauthorized = { upgrade -> blockAccess(c, upgrade) }).also { it.start() }
        watchStall()
        loadSnapshot()
        KeepAliveService.sync(app, this)
    }

    private fun onLink(next: Link) {
        val was = link
        link = next
        if (next == Link.Open) {
            stalled = false; stallTimer?.cancel(); unauthorized = false
            if (disconnected || error.isNotEmpty()) loadSnapshot()
            disconnected = false
        } else {
            if (next == Link.Reconnecting || was == Link.Open) disconnected = true
            if (was == Link.Open) watchStall()
        }
        KeepAliveService.sync(app, this)
    }

    private fun watchStall() {
        stallTimer?.cancel()
        stalled = false
        stallTimer = scope.launch { delay(20_000); if (link != Link.Open) stalled = true }
    }

    fun switchTo(id: String) { store.activeId = id; open(connections.find { it.id == id }) }
    fun retry() { stream?.wake(force = link != Link.Open); loadSnapshot() }
    fun onNetworkChanged() { stream?.wake(networkChanged = true) }

    fun onForeground(on: Boolean) {
        foreground = on
        if (!on) return
        if (livePage) clearVisibleNotices()
        stream?.wake()
        if (client != null) loadSnapshot()
        KeepAliveService.sync(app, this)
    }

    suspend fun finishPairing(target: Pairing, name: String) {
        check(pairingsLoaded) { "无法读取已有配对，请重启后重试" }
        val made = pair(target, name)
        val next = listOf(made) + connections.filter { it.id != made.id && it.relay.hostKey != made.relay.hostKey }
        withContext(Dispatchers.IO) { store.saveConnections(next) }
        connections.filter { previous -> next.none { it.id == previous.id } }.forEach { forget(it.id) }
        connections = next
        store.activeId = made.id
        pairing = false
        open(made)
    }

    suspend fun unpair(c: RemoteClient) {
        if (client !== c) return
        withTimeoutOrNull(6_000) { runCatching { c.revokeSelf() } }
        val next = connections.filter { it.id != c.connection.id }
        withContext(Dispatchers.IO) { store.saveConnections(next) }
        forget(c.connection.id)
        connections = next
        if (client?.connection?.id != c.connection.id) return
        store.activeId = next.firstOrNull()?.id
        open(next.firstOrNull())
    }

    private fun forget(owner: String) {
        Notifier.clear(app, owner)
        drafts.keys.filter { it.startsWith("$owner|") }.forEach { drafts.remove(it) }
        scope.launch { store.forget(owner) }
    }

    private fun blockAccess(c: RemoteClient, upgrade: Boolean) {
        if (client !== c) return
        unauthorized = true
        refresh.reset()
        sessions = emptyList(); projects = emptyList(); questions = emptyList(); runners = emptyList()
        setSession(null)
        if (!upgrade) forget(c.connection.id)
        KeepAliveService.sync(app, this)
    }

    fun changeTheme(value: String) { theme = value; store.theme = value }
    fun changeGrouped(value: Boolean) { grouped = value; store.grouped = value }
    fun changeKeepAlive(value: Boolean) { keepAlive = value; store.keepAlive = value; KeepAliveService.sync(app, this) }

    // ---------- 读取 ----------

    private fun current(c: RemoteClient, sid: String? = null) = client === c && !unauthorized && (sid == null || sessionId == sid)

    /** 重连后第一次读可能正好撞上旧连接作废，只读操作允许再试一次；写操作绝不在这里重试 */
    private suspend fun <T> readTwice(c: RemoteClient, read: suspend () -> T): T = try {
        read()
    } catch (first: RemoteException) {
        if (first.status != 0 || !current(c)) throw first
        delay(500)
        if (!current(c)) throw first
        read()
    }

    private fun fail(c: RemoteClient, cause: Throwable) {
        if (cause is CancellationException) throw cause
        // 断线时横幅已经在说重连，不再叠一条同样意思的错误
        if (current(c) && !((cause as? RemoteException)?.status == 0 && link != Link.Open)) error = cause.message ?: cause.toString()
    }

    fun loadSnapshot(prefer: String? = null) {
        val c = client ?: return
        val finish = refresh.beginSnapshot()
        val selected = sessionId
        val version = questionVersion
        scope.launch {
            try {
                val snap = readTwice(c) { c.snapshot() }
                val events = finish() ?: return@launch
                if (!current(c)) return@launch
                liveIndex = true
                sessions = snap.sessions; projects = snap.projects; runners = snap.agent?.runners.orEmpty()
                events.forEach(::apply)
                scope.launch { cache.saveIndex(c.connection.id, sessions, projects) }
                if (version == questionVersion) { if (snap.questions != null) updateQuestions(snap.questions) else loadQuestions() }
                error = ""
                if (selected != sessionId && sessionId != null && !cached) return@launch
                val target = prefer ?: sessionId?.takeIf { id -> sessions.any { it.id == id } }
                    ?: snap.agent?.activeSessionId ?: snap.sessions.firstOrNull { it.archivedAt == null }?.id
                if (target == null && sessionId != null) setSession(null)
                if (target != null && target != sessionId) setSession(target) else if (target != null) loadHistory(target)
            } catch (cause: Exception) {
                if (finish() != null) fail(c, cause)
            }
        }
    }

    fun loadQuestions() {
        val c = client ?: return
        val version = ++questionVersion
        scope.launch {
            val next = try { c.questions().questions } catch (_: RemoteException) { return@launch }
            if (current(c) && version == questionVersion) updateQuestions(next)
        }
    }

    private fun updateQuestions(next: List<Question>) {
        questions = next
        val ids = next.map { it.id }.toSet()
        val seen = known
        known = ids
        val owner = connection?.id ?: return
        if (seen != null && !foreground) next.filter { it.id !in seen }.forEach { Notifier.ask(app, owner, it, sessions.find { s -> s.id == it.sessionId }?.label) }
        seen?.minus(ids)?.forEach { Notifier.cancel(app, owner, it) }
        clearVisibleNotices()
    }

    private fun clearVisibleNotices() {
        if (!foreground) return
        val owner = connection?.id ?: return
        here.forEach { Notifier.cancel(app, owner, it.id) }
    }

    fun setSession(id: String?) {
        if (id == sessionId && id != null) return
        sessionId = id
        val mine = ++selection
        cached = false; livePage = false; point = null; pointReady = false
        unreadRuns = emptyList()
        recovery?.cancel()
        pendingRead?.cancel()
        history = HistoryPage(); sessionState = null; queue = null; models = ModelsInfo(); changing = false; loadingMore = false; loadingHistory = false
        val c = client ?: return
        if (id == null) return
        scope.launch {
            val saved = cache.load(c.connection.id, id)
            if (mine != selection || !current(c, id)) return@launch
            point = saved?.point
            pointReady = true
            if (!livePage && history.messages.isEmpty() && saved != null && saved.messages.isNotEmpty()) {
                cached = true
                history = HistoryPage(saved.messages)
            }
        }
        recover(c, id)
        loadHistory(id)
    }

    fun readVisible(owner: String, sid: String) {
        val c = client ?: return
        if (!foreground || !livePage || !current(c, sid) || c.connection.id != owner) return
        Notifier.read(app, owner, sid)
        val ids = unreadRuns
        if (ids.isEmpty()) return
        scope.launch {
            try {
                c.markSeen(sid, ids)
                if (current(c, sid) && unreadRuns === ids) unreadRuns = emptyList()
            } catch (_: RemoteException) { /* 下次读历史时按电脑返回的未读列表重试。 */ }
        }
    }

    fun savePoint(owner: String, sid: String, value: ReadingPoint?) {
        if (connection?.id != owner || sid != sessionId || !pointReady || value == point) return
        point = value
        scope.launch { cache.remember(owner, sid, value) }
    }

    fun openSession(id: String) {
        setSession(id)
        val c = client ?: return
        scope.launch { try { c.select(id) } catch (_: RemoteException) { } }
    }

    /** 每从通知点进来一次加一，界面据此回到聊天页 */
    var noticeOpened by mutableStateOf(0); private set
    fun openFromNotice(owner: String, id: String?) {
        if (booting) { wanted = owner to id; return }
        if (connections.none { it.id == owner }) return
        if (connection?.id != owner) switchTo(owner)
        pairing = false
        noticeOpened++
        if (id != null) setSession(id)
    }
    private var wanted: Pair<String, String?>? = null

    private fun loadHistory(sid: String, tailOnly: Boolean = false) {
        val c = client ?: return
        val requestedAt = refresh.ledger.tick()
        val finish = refresh.beginHistory(sid)
        if (history.messages.isEmpty()) loadingHistory = true
        scope.launch {
            try {
                val page = readTwice(c) { c.history(sid, if (tailOnly) 8 else 150) }
                val events = finish(page.messageSeq) ?: return@launch
                if (!current(c, sid)) return@launch
                history = if (cached && !tailOnly) page else mergeTail(history, page, refresh.ledger, requestedAt)
                livePage = true
                unreadRuns = page.unreadRunIds
                cached = false
                clearVisibleNotices()
                sessionState = page.state
                queue = page.queue
                loadingHistory = false
                events.forEach(::apply)
                val saved = history.messages
                scope.launch { cache.save(c.connection.id, sid, saved) }
                if (!tailOnly) { loadModels(sid); recover(c, sid) }
            } catch (cause: Exception) {
                if (finish(null) != null && current(c, sid)) { loadingHistory = false; fail(c, cause) }
            }
        }
    }

    fun loadEarlier() {
        val c = client ?: return
        val sid = sessionId ?: return
        val before = history.nextBefore ?: return
        if (loadingMore) return
        loadingMore = true
        scope.launch {
            try {
                val page = c.history(sid, 150, before)
                if (current(c, sid) && history.nextBefore == before) history = HistoryPage(page.messages + history.messages, hasMore = page.hasMore, nextBefore = page.nextBefore)
            } catch (cause: Exception) { fail(c, cause) } finally { if (current(c, sid)) loadingMore = false }
        }
    }

    private suspend fun readModels(c: RemoteClient, sid: String) {
        try {
            val next = c.models(sid)
            if (current(c, sid)) models = next
        } catch (cause: Exception) { if (current(c, sid)) fail(c, cause) }
    }
    private fun loadModels(sid: String) { val c = client ?: return; scope.launch { readModels(c, sid) } }

    // ---------- 实时事件 ----------

    private fun onEvent(event: Envelope) {
        val sid = event.sessionId ?: sessionId
        val accepted = refresh.accept(event, sid) {
            if (sid != null && sid == sessionId && pendingRead?.isActive != true) pendingRead = scope.launch {
                delay(500)
                while (refresh.reading(sid)) delay(500)
                if (sid == sessionId) loadHistory(sid, tailOnly = true)
            }
        }
        if (!accepted) return
        when (event.channel) {
            "approval", "ui-request", "approval-close", "ui-resolved" -> loadQuestions()
            "session-seen" -> {
                val read = event.sessionId ?: return
                connection?.let { Notifier.read(app, it.id, read) }
                if (sessionId == read) unreadRuns = emptyList()
            }
            "turn-settled", "agent-error" -> {
                if (sid != null && sid == sessionId) loadHistory(sid)
                val reason = event.body?.str("reason")
                if (isTurnCompletionEvent(reason) && !foreground && stream?.replaying != true && event.sessionId != null) {
                    val owner = connection?.id ?: return
                    Notifier.done(app, owner, event.sessionId ?: return, sessions.find { it.id == sid }?.label, failed = event.channel == "agent-error")
                }
            }
            else -> apply(event)
        }
    }

    private fun edit(id: String, change: (Message) -> Message) {
        // 实时事件几乎都落在最后几条上，从尾部找
        val at = history.messages.indexOfLast { it.id == id }
        if (at >= 0) history = history.copy(messages = history.messages.toMutableList().also { it[at] = change(it[at]) })
    }

    private inline fun <reified T> decode(json: kotlinx.serialization.json.JsonElement?): T? =
        json?.let { runCatching { AppJson.decodeFromJsonElement<T>(it) }.getOrNull() }

    private fun apply(event: Envelope) {
        val here = event.sessionId.let { it == null || it == sessionId }
        val p = event.body
        when (event.channel) {
            "msg-add" -> if (here) decode<Message>(p)?.let { m -> if (history.messages.none { it.id == m.id }) history = history.copy(messages = history.messages + m) }
            "msg-update" -> if (here && p != null) {
                val patch = p["patch"] as? JsonObject ?: return
                edit(p.str("id") ?: return) { m ->
                    m.copy(
                        text = patch.str("textDelta")?.let { m.text.orEmpty() + it } ?: patch.str("text") ?: m.text,
                        thinking = patch.str("thinkingDelta")?.let { m.thinking.orEmpty() + it } ?: patch.str("thinking") ?: m.thinking,
                        isError = (patch["isError"] as? JsonPrimitive)?.booleanOrNull ?: m.isError,
                        error = if ("error" in patch) patch.str("error") else m.error,
                        errorMessage = patch.str("errorMessage") ?: m.errorMessage,
                        elapsedMs = (patch["elapsedMs"] as? JsonPrimitive)?.doubleOrNull ?: m.elapsedMs,
                        model = patch.str("model") ?: m.model,
                        artifacts = decode<List<Artifact>>(patch["artifacts"]) ?: m.artifacts
                    )
                }
            }
            "tool" -> if (here && p != null) {
                val call = decode<ToolCall>(p["call"]) ?: return
                val delta = p.str("outputDelta")
                edit(p.str("msgId") ?: return) { m ->
                    val list = m.toolCalls.orEmpty().toMutableList()
                    val at = list.indexOfFirst { it.id == call.id }
                    if (at < 0) list += call.copy(output = (call.output.orEmpty() + delta.orEmpty()).ifEmpty { null })
                    else {
                        val old = list[at]
                        list[at] = call.copy(
                            name = call.name.ifEmpty { old.name }, args = call.args ?: old.args, summary = call.summary ?: old.summary, startedAt = call.startedAt ?: old.startedAt,
                            endedAt = call.endedAt ?: old.endedAt, status = call.status ?: old.status, imageIndexes = call.imageIndexes ?: old.imageIndexes, images = call.images ?: old.images,
                            output = if (delta != null) old.output.orEmpty() + delta else call.output ?: old.output
                        )
                    }
                    m.copy(toolCalls = list)
                }
            }
            "state" -> if (here) decode<SessionState>(p)?.let { next ->
                sessionState = next
                val model = next.model
                val changed = model != null && model.key != models.current?.key
                models = models.copy(
                    current = model ?: models.current, pending = next.pendingModelChange.let { it != null && it.toString() != "false" && it.toString() != "null" },
                    thinking = Thinking(next.thinkingLevel ?: models.thinking?.level.orEmpty(), next.availableThinkingLevels ?: models.thinking?.levels.orEmpty())
                )
                if (changed) sessionId?.let(::loadModels)
            }
            "queue" -> if (here) queue = decode<Queue>(p)
            "runners" -> decode<List<Runner>>(event.payload as? JsonArray ?: p?.get("runners"))?.let { runners = it }
            "session-title" -> {
                val id = event.sessionId ?: return
                val title = p?.str("title")?.ifEmpty { null } ?: return
                sessions = sessions.map { if (it.id == id) it.copy(title = title) else it }
            }
        }
    }

    // ---------- 操作 ----------

    /** 跑一个写操作；失败落到顶部横幅 */
    fun act(then: (() -> Unit)? = null, run: suspend (RemoteClient) -> Unit) {
        val c = client ?: return
        error = ""
        scope.launch { try { run(c); if (current(c)) then?.invoke() } catch (cause: Exception) { fail(c, cause) } }
    }

    fun newSession(projectId: String?) = act { c -> val id = c.newSession(projectId); if (current(c)) loadSnapshot(id) }
    fun pin(id: String, on: Boolean) = act(::loadSnapshot0) { it.pin(id, on) }
    fun archive(id: String, on: Boolean) = act(::loadSnapshot0) { it.archive(id, on) }
    fun delete(id: String) = act({ if (sessionId == id) setSession(null); loadSnapshot() }) {
        it.delete(id)
        cache.delete(it.connection.id, id)
    }
    private fun loadSnapshot0() = loadSnapshot()
    suspend fun rename(id: String, name: String) { val c = client ?: return; c.rename(id, name); sessions = sessions.map { if (it.id == id) it.copy(title = name) else it }; loadSnapshot() }

    fun compact(id: String) {
        if (compacting != null) return
        compacting = id
        val c = client
        act { try { it.compact(id); if (c != null && current(c, id)) loadHistory(id) } finally { compacting = null } }
    }

    fun abort() { val r = runner ?: return; act { it.abort(r.runId, r.taskId) } }
    fun queueOp(op: String, item: QueueItem) { val sid = sessionId ?: return; act { it.queueOp(sid, op, item) } }

    fun change(run: suspend (RemoteClient, String) -> Unit) {
        val c = client ?: return
        val sid = sessionId ?: return
        if (changing) return
        changing = true
        error = ""
        scope.launch {
            try { run(c, sid) } catch (cause: Exception) { if (current(c, sid)) fail(c, cause) } finally {
                withContext(NonCancellable) { if (current(c, sid)) { readModels(c, sid); if (current(c, sid)) changing = false } }
            }
        }
    }

    val answerTarget get() = here.firstOrNull { it.answersInComposer }
    fun draftKey(sid: String? = sessionId) = "${connection?.id}|$sid|${if (sid == sessionId) answerTarget?.id.orEmpty() else ""}"

    private fun recover(c: RemoteClient, sid: String) {
        val key = "${c.connection.id}|$sid|"
        if (recovery?.isActive == true || drafts[key]?.sending == true) return
        recovery = scope.launch {
            try {
                val (item, accepted) = journal.recover(c, sid) ?: return@launch
                if (!current(c, sid)) return@launch
                val now = drafts[key] ?: Draft()
                if (now.sending) return@launch
                if (accepted) {
                    if (now.unconfirmed == item.key) {
                        val matchingImages = now.images.isEmpty() || withContext(Dispatchers.Default) { attachmentDigest(now.images) == item.attachments }
                        if (drafts[key] !== now || !current(c, sid)) return@launch
                        if (now.text == item.text && matchingImages) drafts.remove(key)
                        else drafts[key] = now.copy(unconfirmed = null, needsImage = false)
                    }
                } else if (now.text.isEmpty() && now.images.isEmpty()) {
                    drafts[key] = Draft(item.text, unconfirmed = item.key, needsImage = item.attachments != null)
                }
            } catch (e: Exception) { if (current(c, sid)) fail(c, e) }
        }
    }

    fun clearRecovered() {
        val c = client ?: return
        val key = draftKey()
        val draft = drafts[key] ?: return
        val id = draft.unconfirmed ?: return
        if (draft.sending) return
        drafts.remove(key)
        scope.launch { try { journal.discard(c, id) } catch (e: Exception) { fail(c, e) } }
    }

    fun send(mode: String?) {
        val c = client ?: return
        val target = answerTarget
        var key = draftKey()
        val sent = drafts[key] ?: return
        if (unauthorized || sent.sending || (sent.needsImage && sent.images.isEmpty()) || (sent.text.isBlank() && sent.images.isEmpty())) return
        if (cached) { error = "正在显示缓存，连接电脑并同步后才能发送"; return }
        if (target == null) recovery?.cancel()
        drafts[key] = sent.copy(sending = true)
        error = ""
        scope.launch {
            var ok = false
            try {
                if (target != null) {
                    c.answer(target, buildJsonObject { put("value", sent.text.trim()) })
                    settle(c, target)
                } else {
                    val from = sessionId
                    val sid = from ?: c.newSession(null)?.also { id ->
                        // 会话先建好了：草稿搬过去，这样发送失败时原文和图片还在
                        if (!current(c)) return@launch
                        val destination = "${c.connection.id}|$id|"
                        drafts.moveSending(key, destination, sent)
                        key = destination
                        if (current(c) && sessionId == null) setSession(id)
                    } ?: throw RemoteException(409, "没有可用的会话")
                    journal.send(c, sid, sent.text, sent.images, mode, runners.find { it.sessionId == sid && it.running }?.taskId) { item ->
                        drafts[key]?.let { drafts[key] = it.copy(unconfirmed = item.key) }
                    }
                    if (current(c)) loadSnapshot()
                }
                ok = true
            } catch (cause: Exception) { fail(c, cause) } finally {
                val now = drafts[key]
                if (now != null) drafts[key] = if (ok) Draft(if (now.text == sent.text) "" else now.text, now.images - sent.images.toSet()) else now.copy(sending = false)
            }
        }
    }

    private fun settle(c: RemoteClient, q: Question) {
        if (!current(c)) return
        updateQuestions(questions.filter { it.id != q.id })
        loadQuestions()
    }

    /** 回答一条审批或提问；失败抛出，由卡片就地显示 */
    suspend fun reply(q: Question, run: suspend (RemoteClient) -> Unit) {
        val c = client ?: return
        try { run(c) } catch (cause: Exception) { if (cause !is CancellationException) loadQuestions(); throw cause }
        settle(c, q)
    }

    companion object {
        fun deviceName(): String = listOf(Build.MANUFACTURER.replaceFirstChar(Char::uppercase), Build.MODEL).distinct().joinToString(" ").take(60)
    }
}

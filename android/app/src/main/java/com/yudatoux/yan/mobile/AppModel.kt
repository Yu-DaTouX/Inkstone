package com.yudatoux.yan.mobile

import android.app.Application
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import com.yudatoux.yan.mobile.core.*
import com.yudatoux.yan.mobile.data.LegacyPairing
import com.yudatoux.yan.mobile.data.Store
import com.yudatoux.yan.mobile.data.SendJournal
import com.yudatoux.yan.mobile.data.ReadingCache
import com.yudatoux.yan.mobile.data.SavedDraft
import com.yudatoux.yan.mobile.data.ReadingPoint
import com.yudatoux.yan.mobile.ui.MAX_IMAGES
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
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
    val unconfirmed: String? = null, val needsImage: Boolean = false,
    // copy(text = …) 保留送出时的版本；不能把用户后来写的字算作原发件的一部分。
    val submittedText: String? = if (sending || unconfirmed != null) text else null
) {
    internal fun afterSend(ok: Boolean, sent: Draft) = if (ok) {
        Draft(if (text == submittedText) "" else text, images - sent.images.toSet())
    } else copy(sending = false, submittedText = submittedText.takeIf { unconfirmed != null })

    internal fun sendable(changing: Boolean, converting: Boolean) = !changing && !converting && !sending &&
        (images.isNotEmpty() || (!needsImage && text.isNotBlank()))

    internal fun edit(value: String) = copy(text = value, unconfirmed = null, submittedText = submittedText.takeIf { sending })
}

/**
 * 只存草稿文字和缺图标记，键和传入的一样。
 * 发出去的归发件记录管，这里再存一份会在重启后冒出来，看着像没发过；新任务还没建好会话时例外，那时什么都没发出去。
 * 回答提问的内容可能是密钥，不存。
 */
internal fun unsentDrafts(drafts: Map<String, Draft>): Map<String, SavedDraft> = drafts.filter { (key, d) ->
    key.endsWith("|") && (d.text.isNotBlank() || d.images.isNotEmpty() || d.needsImage) &&
        (d.text != d.submittedText || key.endsWith("|null|"))
}.mapValues { it.value.saved() }

private fun Draft.saved() = SavedDraft(text, needsImage || images.isNotEmpty())

internal fun Draft.rejected(item: SendIntent): Draft {
    if (unconfirmed != item.key && (text.isNotEmpty() || images.isNotEmpty() || needsImage)) return this
    return copy(text = item.text, unconfirmed = null, submittedText = null, needsImage = images.isEmpty() && item.attachments != null)
}

internal fun List<Question>.activeQuestion(selected: String?) =
    firstOrNull { !it.isApproval && it.id == selected } ?: firstOrNull { !it.isApproval }

/** 只有上一份 runners 里正在忙或等待用户的实例本次变成已退出/失败才标未读；空闲退出或上一份没有时不标 */
internal fun newlyExitedSessions(previous: List<Runner>, next: List<Runner>): Set<String> {
    val wasActive = previous.filter { it.busy || (!it.exited && it.waiting) }.mapNotNull { it.runId.ifEmpty { it.sessionId } }.toSet()
    return next.filter { it.exited && it.runId.ifEmpty { it.sessionId } in wasActive }.mapNotNull { it.sessionId }.toSet()
}

/** 历史重放里的 session-seen 只清旧历史带回的 unreadRuns，不能再动列表未读，免得清掉它之后新到的未读 */
internal fun applySessionSeen(
    unread: Set<String>,
    unreadRuns: List<String>,
    activeSessionId: String?,
    seenSessionId: String,
    historyReplay: Boolean
): Pair<Set<String>, List<String>> =
    (if (historyReplay) unread else unread - seenSessionId) to
        (if (activeSessionId == seenSessionId) emptyList() else unreadRuns)

/** 合并模型目录与账号角标刷新结果：切电脑、切会话或已有更新读取时丢弃；新任务页已选好模型/思考档/速度时只更新目录和角标 */
internal fun resolveModelsUpdate(
    current: ModelsInfo,
    next: ModelsInfo,
    sameHost: Boolean,
    targetSessionId: String?,
    activeSessionId: String?,
    sameRead: Boolean,
    keepDraftChoice: Boolean
): ModelsInfo? {
    if (!sameHost || !sameRead || targetSessionId != activeSessionId) return null
    return if (targetSessionId == null && keepDraftChoice) {
        current.copy(
            models = next.models,
            favorites = next.favorites,
            providerOrder = next.providerOrder,
            accountBadges = next.accountBadges
        )
    } else next
}

/** 整个 App 的状态，进程内只有一份：界面和后台保持连接的服务看的是同一个。全部在主线程读写 */
class AppModel(private val app: Application) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val store = Store(app)
    private val journal = SendJournal(store)
    private val cache = ReadingCache(store)
    private var selection = 0
    /** 会话列表已经是电脑刚给的，不是本机缓存 */
    var liveIndex by mutableStateOf(false); private set
    private var disconnected = false
    var livePage by mutableStateOf(false)
        private set
    private var recovery: Job? = null
    private var draftRead: Job? = null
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
    private var draftModel: Model? = null
    private var draftSpeed: String? = null
    private var draftLevel: String? = null
    private var modelRead = 0
    var changing by mutableStateOf(false); private set
    var compacting by mutableStateOf<String?>(null); private set
    val drafts = mutableStateMapOf<String, Draft>()
    private var savedDrafts = emptyMap<String, SavedDraft>()

    var theme by mutableStateOf(store.theme); private set
    var grouped by mutableStateOf(store.grouped); private set
    var reminders by mutableStateOf(store.reminders); private set
    val keepAlive get() = reminders?.enabled
    /** 双栏时左栏宽度（dp）；null 是没拖过，按屏宽取默认 */
    var sideWidth by mutableStateOf(store.sideWidth); private set
    fun dragSide(value: Float) { sideWidth = value }
    fun saveSide(value: Float?) { sideWidth = value; store.sideWidth = value }
    var foreground by mutableStateOf(false); private set
    var unreadRuns by mutableStateOf(emptyList<String>()); private set
    var unread by mutableStateOf(emptySet<String>()); private set
    private var tracksUnread = false

    /** 最近一次从电脑读到或收到状态的时间 */
    var syncedAt by mutableStateOf(0L); private set
    private val plans = mutableStateMapOf<String, List<Todo>>()
    private val since = mutableStateMapOf<String, Long>()
    // 断开过或进程可能被冻结过：这之后看到的「在跑」不知道是什么时候开始的
    private var gap = true
    /** 通知被用户划掉后，这批任务结束前不再弹回来 */
    private var liveHidden by mutableStateOf(false)
    val focus get() = if (unauthorized || !liveIndex || stalled) null else liveTask(runners, questions, sessions, plans, since)
    val live get() = if (liveHidden) null else focus?.let { task ->
        if (task.asking && (reminders?.ask != true || questions.none { it.sessionId == task.sid && !it.silent })) task.copy(asking = false) else task
    }
    fun hideLive() { liveHidden = true }

    /** 账号额度。只在桌面上有额度小组件或打开配额页时才读 */
    var quota by mutableStateOf<Quota?>(null); private set
    suspend fun readQuota(c: RemoteClient): Quota = c.quota().also { if (current(c)) { quota = it; cache.saveQuota(c.connection.id, it) } }
    fun loadQuota() {
        val c = client ?: return
        scope.launch { try { readQuota(c) } catch (cause: CancellationException) { throw cause } catch (_: Exception) { /* 留着上一次的，画面上有时间 */ } }
    }

    /** 正在写新任务：发出去才建会话，这期间刷新列表不能替用户选中别的会话 */
    var composing by mutableStateOf(false); private set
    var newProject by mutableStateOf<String?>(null)

    var todos by mutableStateOf(emptyList<Todo>()); private set
    /** 电脑猜的下一句，原样存着；给界面用的是下面两个 */
    private var suggestion by mutableStateOf<String?>(null)
    var suggestionInk by mutableStateOf("green")
    private val suggested get() = visibleSuggestion(suggestion, history.messages.lastOrNull { it.role == "user" }?.text, !cached && !composing && !unauthorized && history.messages.isNotEmpty(), running, here.isNotEmpty())
    val hint get() = suggested?.takeIf { !isPair(it) }
    val pair get() = suggested?.let { replyPair(it, history.messages.last().takeIf { m -> m.role == "assistant" }?.text) }
    var changes by mutableStateOf<Changes?>(null); private set
    /** 上下文用了多少，跟着改动一起读；刚压缩完电脑端给不出百分比 */
    var context by mutableStateOf<ContextUse?>(null); private set
    /** 正在跑的子 Agent 和后台命令数 */
    var subagentRevision by mutableIntStateOf(0); private set
    var helpers by mutableStateOf(0 to 0); private set
    private var changesRead: Job? = null
    private var helpersRead: Job? = null
    private var helpersDirty = false

    private var stream: EventStream? = null
    private val refresh = Refresh()
    private val backgroundPlans = BackgroundPlans(scope)
    private var questionVersion = 0
    // 重连会把错过的事件一口气补发，每条都触发重读；上一次没读完就作废，不然同时在途的请求超过电脑端上限会被拒
    private var questionsRead: Job? = null
    private var historyRead: Job? = null
    private var pendingRead: Job? = null
    private var titleRead: Job? = null
    private var stallTimer: Job? = null
    private var known: Set<String>? = null

    val connection get() = client?.connection
    val session get() = sessions.find { it.id == sessionId }
    val runner get() = runners.find { it.sessionId == sessionId && it.busy }
    val running get() = runner != null || sessionState?.isStreaming == true || sessionState?.isAgentRunning == true || sessionState?.isCompacting == true
    val here get() = questions.filter { it.sessionId == null || it.sessionId == sessionId }
    val elsewhere get() = questions.filter { it.sessionId != null && it.sessionId != sessionId }

    fun mark(s: SessionItem): Mark = when {
        questions.any { it.sessionId == s.id } -> Mark.Ask
        runners.any { it.sessionId == s.id && it.busy } -> Mark.Running
        s.id in unread -> Mark.Unread
        else -> Mark.None
    }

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
            launch { snapshotFlow { unsentDrafts(drafts) }.collectLatest { delay(300); saveDrafts() } }
            wanted?.invoke()
            wanted = null
        }
    }

    // ---------- 连接 ----------

    private fun open(next: Connection?) {
        stream?.stop()
        titleRead?.cancel()
        stream = null
        liveIndex = false
        backgroundPlans.reset()
        gap = true; plans.clear(); since.clear(); liveHidden = false
        disconnected = false
        refresh.reset()
        val old = client?.connection
        if (old != null && old.id != next?.id) Tunnel.drop(old.relay)
        sessions = emptyList(); projects = emptyList(); runners = emptyList(); questions = emptyList(); known = null
        quota = null; unread = emptySet(); composing = false; newProject = null; beforeNew = null
        unauthorized = false; error = ""; link = Link.Connecting
        client = next?.let(::RemoteClient)
        setSession(null)
        val c = client ?: return KeepAliveService.sync(app, this)
        val initial = selection
        restoreDraft(c, null)
        scope.launch { val saved = cache.quota(c.connection.id); if (current(c) && !unauthorized && quota == null) quota = saved }
        scope.launch {
            val (index, last) = cache.directory(c.connection.id) ?: return@launch
            if (!current(c) || liveIndex || unauthorized) return@launch
            if (index != null) { sessions = index.sessions; projects = index.projects }
            if (initial == selection && last != null && sessions.any { it.id == last }) setSession(last)
        }
        stream = EventStream(c, scope, ::onEvent, onResync = { refresh.reset(); gap = true; loadSnapshot() }, onLink = ::onLink, onUnauthorized = { upgrade -> blockAccess(c, upgrade) },
            active = { foreground && (running || runners.any { it.busy }) }).also { it.start() }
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
            if (next == Link.Reconnecting || was == Link.Open) { disconnected = true; gap = true }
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
        if (!on) return saveDrafts()
        if (keepAlive != true) gap = true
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

    suspend fun unpair() {
        val c = client ?: return
        withTimeoutOrNull(6_000) { runCatching { c.revokeSelf() } }
        val next = connections.filter { it.id != c.connection.id }
        withContext(Dispatchers.IO) { store.saveConnections(next) }
        forget(c.connection.id)
        connections = next
        // 等电脑答复的几秒里可能已经换到另一台，别把人拉回来
        if (client !== c) return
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
        backgroundPlans.reset()
        sessions = emptyList(); projects = emptyList(); questions = emptyList(); runners = emptyList()
        setSession(null)
        if (!upgrade) forget(c.connection.id)
        KeepAliveService.sync(app, this)
    }

    fun changeTheme(value: String) { theme = value; store.theme = value }
    fun changeGrouped(value: Boolean) { grouped = value; store.grouped = value }
    fun changeReminder(kind: Reminder, on: Boolean) {
        reminders = (reminders ?: Reminders()).with(kind, on)
        store.reminders = reminders
        if (!on) Notifier.clear(app, kind)
        KeepAliveService.sync(app, this)
    }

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
                sessions = snap.sessions; projects = snap.projects; track(snap.agent?.runners.orEmpty())
                if (gap) runningIds(runners).forEach(::requestPlan)
                gap = false
                tracksUnread = snap.unreadSessions != null
                unread = snap.unreadSessions.orEmpty().toSet()
                events.forEach { apply(it) }
                scope.launch { cache.saveIndex(c.connection.id, sessions, projects) }
                if (version == questionVersion) { if (snap.questions != null) updateQuestions(snap.questions) else loadQuestions() }
                error = ""
                if (selected != sessionId && sessionId != null && !cached) return@launch
                // 列表里没有不等于删了：刚新建还没发过消息的、排在列表上限之外的都不在里面。确认读不到才换走
                val open = sessionId
                val gone = prefer == null && open != null && sessions.none { it.id == open } &&
                    try { c.history(open, 1); false } catch (cause: RemoteException) { cause.status == 404 }
                if (!current(c) || open != sessionId) return@launch
                val target = prefer ?: open?.takeIf { !gone }
                    ?: if (composing) null else snap.agent?.activeSessionId ?: snap.sessions.firstOrNull { it.archivedAt == null }?.id
                if (target == null && sessionId != null) setSession(null)
                if (target != null && target != sessionId) setSession(target) else if (target != null) loadHistory(target)
            } catch (cause: Exception) {
                if (finish() != null) fail(c, cause)
            }
        }
    }

    private fun requestPlan(sid: String) {
        val c = client ?: return
        if (sid == sessionId || sid !in runningIds(runners)) return
        backgroundPlans.request(sid, c::plan) { id, steps ->
            if (current(c) && id != sessionId && id in runningIds(runners)) plans[id] = steps
        }
    }

    private fun track(next: List<Runner>) {
        val before = runningIds(runners)
        val now = runningIds(next)
        (before - now).forEach { since.remove(it); plans.remove(it); backgroundPlans.forget(it) }
        if (!gap) (now - before).forEach { since[it] = System.currentTimeMillis() }
        if (now.isEmpty()) liveHidden = false
        runners = next
        (now - before).forEach(::requestPlan)
        syncedAt = System.currentTimeMillis()
    }

    fun loadQuestions(silent: Boolean = false) {
        val c = client ?: return
        val version = ++questionVersion
        questionsRead?.cancel()
        questionsRead = scope.launch {
            val next = try { c.questions().questions } catch (_: RemoteException) { return@launch }
            if (current(c) && version == questionVersion) updateQuestions(next, silent)
        }
    }

    private fun updateQuestions(next: List<Question>, silent: Boolean = false) {
        questions = next
        syncedAt = System.currentTimeMillis()
        val ids = next.map { it.id }.toSet()
        val seen = known
        known = ids
        val owner = connection?.id ?: return
        if (seen != null && reminders?.shouldNotify(Reminder.Ask, foreground, silent) == true) {
            next.filter { it.id !in seen && !it.silent }.forEach { Notifier.ask(app, owner, it, sessions.find { s -> s.id == it.sessionId }?.label) }
        }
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
        val previous = sessionId
        selectedQuestion = null
        sessionId = id
        id?.let(backgroundPlans::forget)
        previous?.let(::requestPlan)
        val mine = ++selection
        cached = false; livePage = false; point = null; pointReady = false
        unreadRuns = emptyList()
        todos = emptyList(); changes = null; context = null; helpers = 0 to 0; suggestion = null
        changesRead?.cancel(); helpersRead?.cancel()
        if (id != null) composing = false
        recovery?.cancel()
        pendingRead?.cancel()
        tailDue = false
        modelRead++
        draftModel = null; draftSpeed = null; draftLevel = null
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
        draftRead = restoreDraft(c, id)
        recover(c, id)
        loadHistory(id)
    }

    private fun restoreDraft(c: RemoteClient, sid: String?): Job? {
        val key = "${c.connection.id}|$sid|"
        if (key in drafts || key in savedDrafts) return null
        return scope.launch {
            val saved = cache.draft(c.connection.id, "$sid") ?: return@launch
            if (client !== c || unauthorized || key in drafts) return@launch
            savedDrafts = savedDrafts + (key to saved)
            drafts[key] = Draft(saved.text, needsImage = saved.needsImage)
        }
    }

    private fun saveDrafts() {
        val old = savedDrafts
        val now = unsentDrafts(drafts)
        savedDrafts = now
        (old.keys + now.keys).filter { old[it] != now[it] }.forEach { key ->
            scope.launch { cache.saveDraft(key.substringBefore('|'), key.substringAfter('|').dropLast(1), now[key]) }
        }
    }

    fun readVisible(owner: String, sid: String) {
        val c = client ?: return
        if (!foreground || !livePage || !current(c, sid) || c.connection.id != owner) return
        Notifier.read(app, owner, sid)
        unread = unread - sid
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

    fun startNew(projectId: String?) {
        newProject = projectId ?: newProject ?: session?.projectId ?: projects.firstOrNull()?.id
        val entering = !composing
        composing = true
        if (sessionId != null) {
            beforeNew = sessionId
            setSession(null)
        } else if (entering) {
            modelRead++
        }
    }
    /** 点「新任务」之前开着的会话。双栏里右边不能空着，取消时要回到它 */
    var beforeNew by mutableStateOf<String?>(null); private set
    fun cancelNew(back: Boolean = false) {
        composing = false
        modelRead++
        if (back) beforeNew?.takeIf { id -> sessions.any { it.id == id } }?.let(::openSession)
    }

    fun openSession(id: String) {
        setSession(id)
        val c = client ?: return
        scope.launch { try { c.select(id) } catch (_: RemoteException) { } }
    }

    // 同一目标连续点击也算新请求；离开配对页时不能重新消费旧的入口。
    internal class Navigation(val owner: String, val quota: Boolean = false)
    internal var navigation by mutableStateOf<Navigation?>(null); private set
    internal fun takeNavigation() = navigation.also { navigation = null }?.takeIf { it.owner == connection?.id }

    fun openFromNotice(owner: String, id: String?) {
        if (booting) { wanted = { openFromNotice(owner, id) }; return }
        if (connections.none { it.id == owner }) return
        if (connection?.id != owner) switchTo(owner)
        pairing = false
        if (id != null) setSession(id)
        navigation = Navigation(owner)
    }
    private var wanted: (() -> Unit)? = null

    /** 从额度小组件点进来看配额 */
    fun openQuota(owner: String) {
        if (booting) { wanted = { openQuota(owner) }; return }
        if (connections.none { it.id == owner }) return
        if (connection?.id != owner) switchTo(owner)
        pairing = false
        navigation = Navigation(owner, quota = true)
    }

    /** 从小组件、快捷方式、磁贴点进来写新任务 */
    fun openNew(owner: String) {
        if (booting) { wanted = { openNew(owner) }; return }
        if (connections.none { it.id == owner }) return
        if (connection?.id != owner) switchTo(owner)
        pairing = false
        startNew(null)
        navigation = Navigation(owner)
    }

    /** 分享来的内容接在没写完的新任务后面，不覆盖 */
    fun receiveShared(owner: String?, text: String, images: List<ImageInput>) {
        if (booting) { wanted = { receiveShared(owner, text, images) }; return }
        val c = client ?: return
        if (owner != null && c.connection.id != owner) return
        if (text.isEmpty() && images.isEmpty()) return
        openNew(c.connection.id)
        scope.launch {
            restoreDraft(c, null)?.join()
            if (client !== c) return@launch
            val key = "${c.connection.id}|null|"
            val now = drafts[key] ?: Draft()
            drafts[key] = now.copy(text = listOf(now.text, text).filter { it.isNotBlank() }.joinToString("\n"), images = (now.images + images).take(MAX_IMAGES))
        }
    }

    // 完整历史还没读成的会话：读失败后再来的尾部刷新要改读完整的，不然只剩最后几条
    private var fullDue: String? = null

    private fun loadHistory(sid: String, refreshTail: Boolean = false, liveOnly: Boolean = false) {
        val c = client ?: return
        if (!refreshTail) fullDue = sid
        val tailOnly = refreshTail && fullDue != sid
        val finish = refresh.beginHistory(sid)
        if (history.messages.isEmpty()) loadingHistory = true
        historyRead?.cancel()
        historyRead = scope.launch {
            try {
                val page = readTwice(c) { c.history(sid, if (tailOnly) 8 else 150, liveOnly = liveOnly && tailOnly && livePage) }
                val events = finish(page.messageSeq, page.liveOnly) ?: return@launch
                if (!current(c, sid)) return@launch
                history = if (cached && !tailOnly) page else mergeTail(history, page, refresh.ledger)
                if (page.liveOnly) {
                    events.forEach { apply(it, historyReplay = true) }
                    return@launch
                }
                if (!tailOnly) fullDue = null
                livePage = true
                unreadRuns = page.unreadRunIds
                cached = false
                clearVisibleNotices()
                sessionState = page.state
                queue = page.queue
                todos = page.plan?.takeIf { !it.stale }?.todos.orEmpty()
                plans[sid] = todos
                suggestion = page.suggestion; suggestionInk = page.suggestionInk ?: "green"
                loadingHistory = false
                events.forEach { apply(it, historyReplay = true) }
                val saved = history.messages
                scope.launch { cache.save(c.connection.id, sid, saved) }
                if (!tailOnly) { loadModels(sid); recover(c, sid); loadChanges(c, sid); loadHelpers(c, sid, 0) }
            } catch (cause: Exception) {
                if (finish(null) != null && current(c, sid)) { loadingHistory = false; fail(c, cause) }
            }
        }
    }

    // 顶栏和输入框上方的小标记，读不到就不显示，不打扰用户
    private fun loadChanges(c: RemoteClient, sid: String) {
        changesRead?.cancel()
        changesRead = scope.launch {
            val next = try { c.insight(sid) } catch (_: RemoteException) { return@launch }
            if (current(c, sid)) { changes = next.changes; context = next.stats?.context }
        }
    }

    /** 子 Agent 每动一步都有事件：合并成最多 1.5 秒读一次，读的途中又有变化就再读一遍 */
    private fun loadHelpers(c: RemoteClient, sid: String, wait: Long) {
        helpersDirty = true
        if (helpersRead?.isActive == true) return
        helpersRead = scope.launch {
            while (helpersDirty) {
                delay(wait)
                helpersDirty = false
                val next = try { c.subagents(sid).runs.count { it.status == "running" || it.status == "starting" } to c.jobs(sid).jobs.count { it.live } } catch (_: RemoteException) { return@launch }
                if (current(c, sid)) helpers = next
                delay(1_500)
            }
        }
    }

    suspend fun loadEarlier(until: String? = null): Boolean {
        val c = client ?: return false
        val sid = sessionId ?: return false
        val mine = selection
        if (loadingMore || !current(c, sid)) return false
        loadingMore = true
        try {
            val visited = HashSet<String>()
            while (until == null || history.messages.none { it.id == until && it.role == "user" }) {
                val before = history.nextBefore?.takeIf { history.hasMore && visited.add(it) } ?: return false
                val page = readTwice(c) { c.history(sid, 150, before) }
                if (mine != selection || !current(c, sid)) return false
                history = history.prepend(before, page) ?: return false
                if (until == null) break
            }
            return true
        } catch (_: RemoteException) {
            // 翻页和大纲各自提供重试，不把局部失败留在两个面板的全局横幅。
            return false
        } finally {
            if (mine == selection) loadingMore = false
        }
    }

    suspend fun loadDraftModels() {
        val c = client ?: return
        if (sessionId != null || unauthorized || !liveIndex) return
        val mine = ++modelRead
        try {
            val next = try { c.models(null) } catch (e: RemoteException) {
                // 旧电脑端只支持会话级查询。只借列表，不沿用它的模型、速度或思考档位。
                val source = beforeNew ?: sessions.firstOrNull()?.id
                if (e.status != 400 || source == null) throw e
                val catalog = c.models(source)
                catalog.copy(
                    models = catalog.models.map { m ->
                        if (m.key == catalog.current?.key) m.copy(draftSpeed = catalog.speed?.copy(value = "standard")) else m
                    },
                    current = null, speed = null, thinking = null, pending = false
                )
            }
            resolveModelsUpdate(
                current = models,
                next = next,
                sameHost = current(c),
                targetSessionId = null,
                activeSessionId = sessionId,
                sameRead = mine == modelRead,
                keepDraftChoice = draftModel != null
            )?.let { models = it }
        } catch (cause: Exception) { if (current(c) && sessionId == null && mine == modelRead) fail(c, cause) }
    }

    fun chooseModel(m: Model) {
        if (sessionId != null) return change { cl, sid -> cl.setModel(sid, m) }
        draftModel = m
        draftSpeed = m.draftSpeed?.value?.takeUnless { it == "standard" }
        val thinking = m.draftThinking
        draftLevel = draftLevel?.takeIf { thinking != null }?.let { clampLevel(it, thinking!!.levels) }
        models = models.copy(current = m, speed = m.draftSpeed, thinking = thinking?.copy(level = draftLevel ?: thinking.level))
    }

    fun chooseSpeed(m: Model, speed: String) {
        if (sessionId != null) return change { cl, sid -> cl.setSpeed(sid, m, speed) }
        draftModel = m
        draftSpeed = speed
        models = models.copy(speed = models.speed?.copy(value = speed))
    }

    fun chooseLevel(level: String) {
        if (sessionId != null) return change { cl, sid -> cl.setThinking(sid, level) }
        val m = draftModel ?: models.current ?: return
        if (draftModel == null) { draftModel = m; draftSpeed = models.speed?.value?.takeUnless { it == "standard" } }
        draftLevel = level
        models = models.copy(thinking = models.thinking?.copy(level = level))
    }

    private suspend fun readModels(c: RemoteClient, sid: String) {
        val mine = ++modelRead
        try {
            val next = c.models(sid)
            resolveModelsUpdate(
                current = models,
                next = next,
                sameHost = current(c),
                targetSessionId = sid,
                activeSessionId = sessionId,
                sameRead = mine == modelRead,
                keepDraftChoice = false
            )?.let { models = it }
        } catch (cause: Exception) { if (current(c, sid) && mine == modelRead) fail(c, cause) }
    }
    private fun loadModels(sid: String) { val c = client ?: return; scope.launch { readModels(c, sid) } }
    private fun refreshBadges() {
        val sid = sessionId
        if (sid != null) loadModels(sid)
        else if (composing || models.models.isNotEmpty()) scope.launch { loadDraftModels() }
    }

    // ---------- 实时事件 ----------

    private var tailDue = false
    private fun onEvent(event: Envelope) {
        val sid = event.sessionId ?: if (event.channel == "todos") null else sessionId
        val accepted = refresh.accept(event, sid) {
            if (event.channel == "ui-deadline") loadQuestions(event.silent)
            else if (event.channel == "codex-badges-changed") refreshBadges()
            else if (event.channel == "session-title" || event.channel == "sessions-changed") {
                val c = client ?: return@accept
                if (titleRead?.isActive != true) titleRead = scope.launch {
                    delay(250)
                    if (current(c)) loadSnapshot()
                }
            } else if (event.channel == "todos" && sid != null && sid != sessionId) {
                requestPlan(sid)
            } else if (sid != null && sid == sessionId) {
                // 同一批里只要有新增消息、工具或队列变化，就不能只补正在生成的文字。
                if (event.channel != "msg-update") tailDue = true
                if (pendingRead?.isActive != true) pendingRead = scope.launch {
                    delay(90)
                    while (refresh.reading(sid)) delay(30)
                    val liveOnly = !tailDue
                    tailDue = false
                    if (sid == sessionId) loadHistory(sid, refreshTail = true, liveOnly = liveOnly)
                }
            }
        }
        if (!accepted) return
        when (event.channel) {
            "approval", "ui-request", "approval-close", "ui-resolved" -> loadQuestions(event.silent)
            "session-seen" -> {
                val read = event.sessionId ?: return
                connection?.let { Notifier.read(app, it.id, read) }
                apply(event)
            }
            "fast-mode" -> if (sid != null && sid == sessionId) loadModels(sid)
            "turn-settled", "agent-error" -> {
                if (sid != null && sid == sessionId) loadHistory(sid)
                // agent-error 之后还可能自动重试，只有 turn-settled 才确认本轮结束。
                if (event.channel != "turn-settled") return
                apply(event)
                if (isTurnCompletionEvent(event.body?.str("reason")) && event.body?.str("outcome") != "stopped" && stream?.replaying != true &&
                    reminders?.shouldNotify(Reminder.Done, foreground, event.silent) == true) {
                    val owner = connection?.id ?: return
                    Notifier.done(app, owner, event.sessionId ?: return, sessions.find { it.id == sid }?.label, failed = event.body?.str("outcome") == "failed")
                }
            }
            "subagent", "terminal-jobs" -> {
                val c = client
                if (c != null && sid != null && sid == sessionId) {
                    if (event.channel == "subagent") subagentRevision++
                    loadHelpers(c, sid, 0)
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

    private fun apply(event: Envelope, historyReplay: Boolean = false) {
        val here = sessionId != null && event.sessionId.let { it == null || it == sessionId }
        val p = event.body
        when (event.channel) {
            "session-seen" -> {
                val read = event.sessionId ?: return
                val (nextUnread, nextRuns) = applySessionSeen(unread, unreadRuns, sessionId, read, historyReplay)
                unread = nextUnread
                unreadRuns = nextRuns
            }
            "turn-settled" -> if (tracksUnread && isTurnCompletionEvent(p?.str("reason"))) {
                val ended = event.sessionId ?: return
                unread = if (p?.str("outcome") == "stopped") unread - ended else unread + ended
            }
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
            // 别的扩展也用这个频道，只认自己的 key；没写明是哪个会话的不猜
            "status" -> if (p?.str("key") == SUGGESTION_KEY && event.owner != null && event.owner == sessionId) suggestion = p.str("text")
            "todos" -> decode<List<Todo>>(event.payload)?.let { next ->
                val owner = event.sessionId ?: return
                backgroundPlans.forget(owner)
                if (here) todos = next
                if (here || owner in runningIds(runners)) plans[owner] = next
            }
            "runners" -> decode<List<Runner>>(event.payload as? JsonArray ?: p?.get("runners"))?.let { next ->
                val exited = newlyExitedSessions(runners, next)
                track(next)
                if (tracksUnread && exited.isNotEmpty()) unread = unread + exited
            }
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

    fun cancelQuotaResume(id: String, at: Long) = act(::loadSnapshot0) { it.cancelQuotaResume(id, at) }
    fun pin(id: String, on: Boolean) = act(::loadSnapshot0) { it.pin(id, on) }
    fun archive(id: String, on: Boolean) = act(::loadSnapshot0) { it.archive(id, on) }
    fun delete(id: String) = act({ if (sessionId == id) setSession(null); loadSnapshot() }) {
        it.delete(id)
        drafts.remove("${it.connection.id}|$id|")
        cache.delete(it.connection.id, id)
    }
    private fun loadSnapshot0() = loadSnapshot()
    suspend fun rename(id: String, name: String) {
        val c = client ?: return
        c.rename(id, name)
        if (!current(c)) return
        sessions = sessions.map { if (it.id == id) it.copy(title = name) else it }
        loadSnapshot()
    }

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

    private var selectedQuestion by mutableStateOf<String?>(null)
    val activeQuestion get() = if (composing) null else here.activeQuestion(selectedQuestion)
    val answerTarget get() = activeQuestion?.takeIf { it.answersInComposer }
    fun selectQuestion(id: String) { selectedQuestion = id }

    private val conversions = mutableStateMapOf<String, Unit>()
    fun converting(key: String) = key in conversions
    fun addImages(key: String, read: suspend () -> List<ImageInput?>) {
        val source = client ?: return
        if (!key.startsWith("${source.connection.id}|") || !key.endsWith("|") || converting(key) || drafts[key]?.sending == true) return
        conversions[key] = Unit
        scope.launch {
            try {
                val made = withContext(Dispatchers.IO) { read() }
                if (!current(source)) return@launch
                if (made.any { it == null }) error = "有图片读不出来，已跳过"
                val now = drafts[key] ?: Draft()
                if (now.images.size + made.size > MAX_IMAGES) error = "一次最多发 $MAX_IMAGES 张图片"
                drafts[key] = now.copy(images = (now.images + made.filterNotNull()).take(MAX_IMAGES))
            } finally { conversions.remove(key) }
        }
    }

    fun canSend(draft: Draft): Boolean = client != null && !cached && !unauthorized &&
        activeQuestion?.answersInComposer != false && draft.sendable(changing, converting(draftKey()))
    fun draftKey(sid: String? = sessionId) = "${connection?.id}|$sid|${if (sid == sessionId) answerTarget?.id.orEmpty() else ""}"

    private fun recover(c: RemoteClient, sid: String) {
        val key = "${c.connection.id}|$sid|"
        if (recovery?.isActive == true || drafts[key]?.sending == true) return
        recovery = scope.launch {
            try {
                // 即使历史页先返回，也必须先读完新版草稿，不能让旧回执抢先填入输入框。
                draftRead?.join()
                val receipt = journal.recover(c, sid) ?: return@launch
                val item = receipt.item
                if (!current(c, sid)) return@launch
                val now = drafts[key] ?: Draft()
                if (now.sending) return@launch
                if (receipt.state == "accepted") {
                    if (now.unconfirmed == item.key) {
                        val matchingImages = now.images.isEmpty() || withContext(Dispatchers.Default) { attachmentDigest(now.images) == item.attachments }
                        if (drafts[key] !== now || !current(c, sid)) return@launch
                        if (now.text == item.text && matchingImages) drafts.remove(key)
                        else drafts[key] = now.copy(unconfirmed = null, submittedText = null)
                    }
                } else if (receipt.state == "rejected") {
                    if (now.unconfirmed != null && now.unconfirmed != item.key) return@launch
                    val restored = now.rejected(item)
                    drafts[key] = restored
                    receipt.saveRejected {
                        val saved = restored.saved()
                        if (cache.saveDraft(c.connection.id, sid, saved) == null) return@saveRejected false
                        if (!current(c, sid) || drafts[key] !== restored) return@saveRejected false
                        savedDrafts = savedDrafts + (key to saved)
                        true
                    }
                } else if (now.text.isEmpty() && now.images.isEmpty() && !now.needsImage) {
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
        if (!canSend(sent)) return
        if (target == null) recovery?.cancel()
        drafts[key] = sent.copy(sending = true, submittedText = sent.text)
        saveDrafts()
        error = ""
        scope.launch {
            var ok = false
            try {
                if (target != null) {
                    c.answer(target, buildJsonObject { put("value", sent.text.trim()) })
                    settle(c, target)
                } else {
                    val from = sessionId
                    val chosen = draftModel
                    val speed = draftSpeed
                    val level = draftLevel
                    val mine = selection
                    val sid = from ?: c.newSession(newProject)?.also { id ->
                        // 先配置新实例，失败不能按电脑的默认模型发出；切换页面后也不动另一份草稿。
                        if (!current(c) || mine != selection) return@launch
                        if (chosen != null) {
                            c.setModel(id, chosen)
                            if (!current(c) || mine != selection) return@launch
                            // 换模型会重设档位，所以档位排在模型后面
                            if (level != null) {
                                c.setThinking(id, level)
                                if (!current(c) || mine != selection) return@launch
                            }
                            if (speed != null) c.setSpeed(id, chosen, speed)
                        }
                        // 会话先建好了：草稿（含等待时又写的字）搬过去，这样发送失败时原文和图片还在
                        if (!current(c) || mine != selection) return@launch
                        val now = drafts.remove(key) ?: sent; key = "${c.connection.id}|$id|"; drafts[key] = now.copy(sending = true, submittedText = sent.text)
                        if (current(c) && sessionId == null) setSession(id)
                    } ?: throw RemoteException(409, "没有可用的会话")
                    journal.send(c, sid, sent.text, sent.images, mode, runners.find { it.sessionId == sid && it.busy }?.taskId) { item ->
                        drafts[key]?.takeIf { it.text == sent.text }?.let { drafts[key] = it.copy(unconfirmed = item.key) }
                    }
                    if (current(c)) loadSnapshot()
                }
                ok = true
            } catch (cause: Exception) { fail(c, cause) } finally {
                val now = drafts[key]
                if (now != null) drafts[key] = now.afterSend(ok, sent)
            }
        }
    }

    /** 点了现成的回答。双击、建议刚好被撤掉都不能再发；发送失败时文字留在输入框里 */
    fun replyWith(text: String) {
        if (!canSend(Draft(text)) || pair?.choices?.contains(text) != true || (drafts[draftKey()] ?: Draft()) != Draft()) return
        drafts[draftKey()] = Draft(text)
        send(null)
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

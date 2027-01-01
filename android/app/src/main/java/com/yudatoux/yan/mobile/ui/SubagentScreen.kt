package com.yudatoux.yan.mobile.ui

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

internal class SubagentReader(initial: String, private val fetch: suspend (String?) -> HistoryPage) {
    var page by mutableStateOf(HistoryPage()); private set
    var status by mutableStateOf(initial); private set
    var ready by mutableStateOf(false); private set
    var older by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    var blocked by mutableStateOf(false); private set
    val running get() = status == "running" || status == "starting"
    private val lock = Mutex()

    suspend fun loadEarlier(): Boolean = read(true)
    suspend fun read(earlier: Boolean = false): Boolean = lock.withLock {
        if (blocked) return false
        val cursor = if (earlier) page.nextBefore ?: return false else null
        older = earlier
        try {
            val response = fetch(cursor)
            currentCoroutineContext().ensureActive()
            // 图片与成果的下载接口按主会话寻址，不能拿父会话里同名的消息代替。
            val next = response.copy(messages = response.messages.map { m ->
                m.copy(images = null, artifacts = null, toolCalls = m.toolCalls?.map { it.copy(imageIndexes = null, images = null) })
            })
            page = if (cursor == null) mergeTail(page, next) else page.prepend(cursor, next) ?: return false
            if (!earlier) status = response.status ?: status
            ready = true
            error = null
            true
        } catch (e: RemoteException) {
            blocked = e.status in listOf(403, 404, 410)
            error = if (e.code == "version_mismatch" || e.code == "unknown_action") "电脑端版本较旧，更新后可查看" else e.message ?: "读取失败"
            false
        } finally { older = false }
    }
}

@Composable
internal fun SubagentScreen(model: AppModel, sid: String, run: Subagent, back: () -> Unit) {
    val client = model.client ?: return
    key(client, sid, run.id) {
        val reader = remember { SubagentReader(run.status) { client.subagentHistory(sid, run.id, it) } }
        val wake = remember { Channel<Unit>(Channel.CONFLATED) }
        val active = model.foreground && model.link == Link.Open
        LaunchedEffect(active, model.subagentRevision) {
            if (active && !reader.blocked && (reader.running || !reader.ready || reader.error != null)) wake.trySend(Unit)
        }
        LaunchedEffect(reader) {
            while (!reader.blocked) {
                if (reader.running && model.foreground && model.link == Link.Open) {
                    if (withTimeoutOrNull(5_000) { wake.receive() } != null && reader.ready) delay(800)
                } else wake.receive()
                wake.tryReceive()
                if (model.foreground && model.link == Link.Open) reader.read()
                if (!reader.running) wake.tryReceive()
            }
        }
        Column(Modifier.fillMaxSize().windowInsetsPadding(bottomBar())) {
            TopBar(run.title ?: run.task ?: "子 Agent", statusName(reader.status), left = { BackBtn(back) })
            val problem = reader.error ?: if (!active && (!reader.ready || reader.running)) "正在重连电脑…" else null
            if (problem != null) Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Note(problem, Modifier.weight(1f))
                if (active && !reader.blocked) Btn("重试") { wake.trySend(Unit) }
            }
            if (reader.ready || problem == null) {
                MessageList(model, remember { ChatScroll() }, Modifier.weight(1f).fillMaxWidth(), remember { DockSpace() }, 0.dp, reader, {}, {})
            }
        }
    }
}

package com.yudatoux.yan.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.Link
import com.yudatoux.yan.mobile.core.SearchHit
import com.yudatoux.yan.mobile.core.SessionItem
import kotlinx.coroutines.delay

internal fun sessionGroupKey(title: String, pinned: Boolean) = if (pinned) "g:pinned" else "g:group:$title"

internal class SessionSearch {
    var query by mutableStateOf("")
    var hits by mutableStateOf<List<SearchHit>?>(null)
    var searching by mutableStateOf(false)
}

@Composable
internal fun rememberSessionSearch(client: Any?) = remember(client) { SessionSearch() }

@Composable
fun SessionList(model: AppModel, onOpen: (String) -> Unit, onNew: () -> Unit, onMenu: (SessionItem) -> Unit, onSettings: () -> Unit, onComputers: () -> Unit) {
    val client = model.client.takeUnless { model.unauthorized }
    val search = rememberSessionSearch(client)
    var query by search::query
    var hits by search::hits
    var searching by search::searching
    var archived by remember(client) { mutableStateOf(false) }
    val haptic = LocalHapticFeedback.current
    LaunchedEffect(query, client) {
        hits = null
        val q = query.trim()
        searching = q.length >= 2 && client != null
        if (!searching) return@LaunchedEffect
        delay(350)
        hits = runCatching { client!!.search(q).hits }.getOrNull()
        searching = false
    }
    val q = query.trim()
    val list = model.sessions.filter { (it.archivedAt != null) == archived && (q.isEmpty() || it.label.contains(q, true) || model.projectName(it).contains(q, true)) }
    val groups: List<Pair<String?, List<SessionItem>>> = remember(list, model.grouped, model.projects, q) {
        val pinned = list.filter { it.pinned }
        val rest = list.filter { !it.pinned }.sortedByDescending { it.at }
        listOfNotNull(("已置顶" to pinned).takeIf { pinned.isNotEmpty() }) +
            if (model.grouped && q.isEmpty()) rest.groupBy { model.projectName(it).ifEmpty { "其他" } }.map { it.key to it.value } else listOf((if (pinned.isEmpty()) null else "最近") to rest)
    }

    Column(Modifier.fillMaxSize().background(c.side).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Start).union(bottomBar()))) {
        Row(Modifier.padding(start = 16.dp, end = 6.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(if (archived) "已归档" else "会话", Modifier.weight(1f), style = T.title)
            IconBtn(Icons.Folder, if (model.grouped) "改为按时间排列" else "改为按项目分组", tint = if (model.grouped) c.accentText else c.fg2) { model.changeGrouped(!model.grouped) }
            IconBtn(Icons.Archive, if (archived) "返回会话列表" else "查看已归档", tint = if (archived) c.accentText else c.fg2) { archived = !archived }
            IconBtn(Icons.Plus, "新建会话", onClick = onNew)
        }
        Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp).clip(R.ctl).background(c.muted).height(44.dp).padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Ic(Icons.Search, 17.dp, c.fg3)
            Box(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                Plain(query, { query = it }, "搜索标题和聊天内容")
            }
            if (query.isNotEmpty()) IconBtn(Icons.Close, "清空", size = 16.dp) { query = "" }
        }
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
            groups.forEach { (title, items) ->
                if (title != null && items.isNotEmpty()) item(key = sessionGroupKey(title, items.first().pinned)) { Text(title, Modifier.padding(start = 14.dp, top = 14.dp, bottom = 4.dp), c.fg3, style = T.tiny, fontWeight = FontWeight.Medium) }
                items(items, key = { it.id }) { s ->
                    SessionRow(model, s, s.id == model.sessionId, { onOpen(s.id) }) { haptic.performHapticFeedback(HapticFeedbackType.LongPress); onMenu(s) }
                }
            }
            if (q.length >= 2) {
                item(key = "hits") { Text(if (searching) "正在搜索聊天内容…" else if (hits == null) "聊天内容搜索失败，请检查连接" else if (hits!!.isEmpty()) "聊天内容里没有找到" else "聊天内容", Modifier.padding(start = 14.dp, top = 14.dp, bottom = 4.dp), c.fg3, style = T.tiny) }
                items(hits.orEmpty(), key = { "h:${it.sessionId}" }) { hit ->
                    Row2(model.sessions.find { it.id == hit.sessionId }?.label ?: "会话", hit.snippet.trim()) { onOpen(hit.sessionId) }
                }
            } else if (list.isEmpty()) item(key = "none") {
                Box(Modifier.fillMaxWidth().padding(40.dp), Alignment.Center) { if (model.link != Link.Open && model.sessions.isEmpty()) Spinner() else Note(if (archived) "没有归档的会话" else if (q.isEmpty()) "还没有会话" else "没有匹配的标题") }
            }
        }
        Row(Modifier.padding(horizontal = 8.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) {
                Row2(model.connection?.computerName.orEmpty(), if (model.unauthorized) "配对已失效" else when (model.link) { Link.Open -> if (client?.tunnel?.via == "relay") "已连接 · 公网中继" else "已连接 · 内网直连"; Link.Connecting -> "正在连接…"; Link.Reconnecting -> "正在重连…" }, Icons.Monitor, lines = 1, onClick = onComputers)
            }
            IconBtn(Icons.Settings, "设置", onClick = onSettings)
        }
    }
}

@Composable
private fun SessionRow(model: AppModel, s: SessionItem, selected: Boolean, onClick: () -> Unit, onLong: () -> Unit) {
    val waiting = model.questions.filter { it.sessionId == s.id }
    val running = model.runners.any { it.sessionId == s.id && it.running }
    Row2(s.label, if (model.grouped) null else model.projectName(s), selected = selected, onLongClick = onLong, onClick = onClick, trailing = {
        when {
            waiting.isNotEmpty() -> Text(if (waiting.any { it.sensitive }) "等你确认" else "等你回答", Modifier.clip(CircleShape).background(c.askBg).padding(horizontal = 8.dp, vertical = 3.dp), c.askText, style = T.tiny, fontWeight = FontWeight.Medium)
            running -> Spinner(13.dp)
            else -> Text(ago(s.at), color = c.fg3, style = T.tiny, maxLines = 1, overflow = TextOverflow.Clip)
        }
    })
}

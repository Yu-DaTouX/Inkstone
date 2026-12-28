package com.yudatoux.yan.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.*
import kotlinx.coroutines.delay

/** 首页的滚动位置、搜索和折叠状态放在页面外层：进会话再回来时首页会重建 */
class HomeState {
    val list = LazyListState()
    var searching by mutableStateOf(false)
    var query by mutableStateOf("")
    var archived by mutableStateOf(false)
    val closed = mutableStateMapOf<String, Boolean>()
    val full = mutableStateMapOf<String, Boolean>()
    fun endSearch() { searching = false; query = "" }
}

private const val PER_PROJECT = 5

@Composable
fun Home(model: AppModel, state: HomeState, wide: Boolean, onOpen: (String) -> Unit, onNew: (String?) -> Unit, onMenu: (SessionItem) -> Unit, onSettings: () -> Unit, onComputers: () -> Unit) {
    var hits by remember { mutableStateOf<List<SearchHit>?>(null) }
    var looking by remember { mutableStateOf(false) }
    var filter by remember { mutableStateOf(false) }
    val client = model.client
    val haptic = LocalHapticFeedback.current
    val q = state.query.trim()
    LaunchedEffect(q, client) {
        hits = null
        looking = q.length >= 2 && client != null
        if (!looking) return@LaunchedEffect
        delay(350)
        hits = try { client!!.search(q).hits } catch (_: RemoteException) { null }
        looking = false
    }
    BackHandler(state.archived) { state.archived = false }
    BackHandler(state.searching) { state.endSearch() }

    val list = model.sessions.filter { (it.archivedAt != null) == state.archived && (q.isEmpty() || it.label.contains(q, true) || model.projectName(it).contains(q, true)) }
    val groups = remember(list, model.grouped, model.projects, model.questions, model.runners, model.unread, q, state.archived) {
        if (q.isNotEmpty() || state.archived) listOf(HomeGroup("flat", "", list.sortedByDescending { if (state.archived) it.archivedAt ?: 0.0 else it.at }))
        else homeGroups(list, model.grouped, model::projectName, model::mark)
    }
    val named = !model.grouped || q.isNotEmpty() || state.archived
    val bottom = bottomBar().asPaddingValues().calculateBottomPadding()

    Box(Modifier.fillMaxSize().background(if (wide) c.side else c.bg)) {
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(if (wide) WindowInsetsSides.Top + WindowInsetsSides.Start else WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
            if (state.archived) Row(Modifier.height(BAR).padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                RoundBtn(Icons.Back, "返回") { state.archived = false }
                Text("已归档", Modifier.weight(1f).padding(start = 8.dp), fontWeight = FontWeight.SemiBold)
            } else HomeHeader(model, onComputers, { filter = true }, onSettings)
            if (model.unauthorized) {
                Column(Modifier.weight(1f).fillMaxWidth().padding(32.dp), Arrangement.Center, Alignment.CenterHorizontally) {
                    Logo(40.dp, c.fg3)
                    Text("配对已失效", Modifier.padding(top = 18.dp), style = T.title)
                    Note("在电脑上重新生成二维码", Modifier.padding(top = 4.dp, bottom = 20.dp))
                    Btn("重新配对", kind = Kind.Primary) { model.pairing = true }
                }
                return@Column
            }
            Banner(model)
            LazyColumn(Modifier.weight(1f).fillMaxWidth().topFade(if (wide) c.side else c.bg, state.list::scrolled), state.list, contentPadding = PaddingValues(start = 8.dp, end = 8.dp, bottom = bottom + 100.dp)) {
                groups.forEach { g ->
                    val closed = g.project && state.closed[g.key] == true
                    if (g.title.isNotEmpty()) item(key = "g:${g.key}", contentType = "group") { GroupHead(g, closed, { state.closed[g.key] = !closed }) { onNew(g.key.removePrefix("p:").takeIf { id -> model.projects.any { it.id == id } }) } }
                    if (closed) return@forEach
                    val limit = if (g.project && state.full[g.key] != true && g.items.size > PER_PROJECT + 1) PER_PROJECT else g.items.size
                    items(g.items.take(limit), key = { it.id }, contentType = { "row" }) { s ->
                        SessionRow(model, s, wide && s.id == model.sessionId, named, { onOpen(s.id) }) { haptic.performHapticFeedback(HapticFeedbackType.LongPress); onMenu(s) }
                    }
                    if (limit < g.items.size) item(key = "m:${g.key}", contentType = "more") {
                        Text("还有 ${g.items.size - limit} 个", Modifier.clip(R.ctl).clickable(role = Role.Button) { state.full[g.key] = true }.padding(horizontal = 14.dp, vertical = 14.dp), c.fg3, style = T.small)
                    }
                }
                if (q.length >= 2) {
                    item(key = "hits") { Head(if (looking) "正在搜聊天内容…" else if (hits == null) "没搜成，请检查连接" else if (hits!!.isEmpty()) "聊天内容里没有" else "聊天内容") }
                    items(hits.orEmpty(), key = { "h:${it.sessionId}" }) { hit -> Row2(model.sessions.find { it.id == hit.sessionId }?.label ?: "会话", hit.snippet.trim()) { onOpen(hit.sessionId) } }
                } else if (list.isEmpty()) item(key = "none") {
                    if (!model.liveIndex && model.sessions.isEmpty()) Skeleton()
                    else Column(Modifier.fillParentMaxHeight(.7f).fillMaxWidth(), Arrangement.Center, Alignment.CenterHorizontally) {
                        if (q.isEmpty() && !state.archived) { Logo(40.dp, c.fg3); Spacer(Modifier.height(16.dp)); Text("从下面交代第一件事", color = c.fg2) }
                        else Note(if (state.archived) "没有归档的会话" else "没有匹配的会话")
                    }
                }
            }
        }
        val base = if (wide) c.side else c.bg
        if (!model.unauthorized) Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Brush.verticalGradient(0f to base.copy(alpha = 0f), .3f to base.copy(alpha = .94f), 1f to base)).windowInsetsPadding(bottomBar()).padding(start = 14.dp, end = 14.dp, top = 24.dp, bottom = bottomGap())) {
            // 没有归属的提问，和归属会话不在列表里的提问，没有哪一行能标出来：直接放在首页回答
            val loose = model.questions.filter { ask -> ask.sessionId?.let { id -> model.liveIndex && model.sessions.none { it.id == id } } ?: !wide }
            if (loose.isNotEmpty()) AskDock(model, loose, hasComposer = false) else if (state.searching) SearchBar(state) else Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(Modifier.weight(1f).height(52.dp).clip(R.pill).background(c.surface).border(1.dp, c.line2, R.pill).clickable(role = Role.Button) { onNew(null) }.padding(horizontal = 18.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    Ic(Icons.Plus, 20.dp, c.fg2); Text("新任务", color = c.fg2, style = T.row)
                }
                Box(Modifier.size(52.dp).clip(R.pill).background(c.surface).border(1.dp, c.line2, R.pill).clickable(role = Role.Button) { state.searching = true }, Alignment.Center) { Ic(Icons.Search, 20.dp, c.fg2, "搜索") }
            }
        }
    }
    if (filter) Sheet("排列方式", { filter = false }) {
        Segmented(listOf(false to "按状态", true to "按项目"), model.grouped, Modifier.padding(horizontal = 14.dp)) { model.changeGrouped(it) }
        Spacer(Modifier.height(8.dp))
        val old = model.sessions.count { it.archivedAt != null }
        Row2("已归档", icon = Icons.Archive, trailing = { Note("$old") }) { filter = false; state.archived = true }
    }
}

@Composable
private fun HomeHeader(model: AppModel, onComputers: () -> Unit, onFilter: () -> Unit, onSettings: () -> Unit) {
    val name = model.connection?.computerName.orEmpty()
    val style = T.small.copy(fontWeight = FontWeight.Medium)
    val measure = rememberTextMeasurer()
    val nameWidth = with(LocalDensity.current) { measure.measure(name, style, softWrap = false).size.width.toDp() }
    BoxWithConstraints(Modifier.fillMaxWidth().padding(start = 18.dp, end = 14.dp)) {
        // 给连接中的转圈留足空间，避免连上时标题来回跳行。
        val stacked = maxWidth < 22.dp + 12.dp + nameWidth + (13 * 2 + 11 + 8 * 2 + 13).dp + 48.dp * 2
        Column {
            Row(Modifier.height(if (stacked) 48.dp else BAR), verticalAlignment = Alignment.CenterVertically) {
                Logo(22.dp)
                Spacer(Modifier.width(12.dp))
                Box(Modifier.weight(1f)) { if (!stacked) ComputerPill(model, name, false, onComputers) }
                IconBtn(Icons.Filter, "排列方式", onClick = onFilter)
                IconBtn(Icons.Settings, "设置", onClick = onSettings)
            }
            if (stacked) ComputerPill(model, name, true, onComputers)
        }
    }
}

/** 连着哪台电脑、连上没有：绿点已连接，转圈在连，红点连不上 */
@Composable
private fun ComputerPill(model: AppModel, name: String, stacked: Boolean, onClick: () -> Unit) {
    val bad = model.unauthorized || model.stalled
    val open = model.link == Link.Open && !bad
    val said = if (bad) "连不上" else if (open) "已连接" else "正在连接"
    Row(Modifier.heightIn(min = 48.dp).clip(R.pill).clickable(role = Role.Button, onClick = onClick).semantics { stateDescription = said }, verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.clip(R.pill).background(c.muted).heightIn(min = 36.dp).padding(horizontal = 13.dp, vertical = 6.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            if (open || bad) Box(Modifier.size(8.dp).background(if (bad) c.fail else c.ok, CircleShape)) else Spinner(11.dp, c.fg3)
            Text(name, Modifier.weight(1f, stacked), style = T.small, fontWeight = FontWeight.Medium, maxLines = if (stacked) 2 else 1, overflow = TextOverflow.Ellipsis)
            Ic(Icons.Down, 13.dp, c.fg3)
        }
    }
}

@Composable
private fun Head(text: String) = Text(text, Modifier.padding(start = 14.dp, top = 20.dp, bottom = 6.dp), c.fg3, style = T.small, fontWeight = FontWeight.Medium)

@Composable
private fun GroupHead(g: HomeGroup, closed: Boolean, onToggle: () -> Unit, onNew: () -> Unit) {
    if (!g.project) return Head(g.title)
    Row(Modifier.padding(top = 10.dp).fillMaxWidth().clip(R.ctl).clickable(role = Role.Button, onClick = onToggle).semantics { stateDescription = if (closed) "已收起" else "已展开" }.padding(start = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Ic(Icons.Folder, 16.dp, c.fg3)
            Text(g.title, Modifier.weight(1f, false).padding(horizontal = 9.dp), c.fg2, style = T.small, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Ic(if (closed) Icons.Right else Icons.Down, 13.dp, c.fg3)
        }
        IconBtn(Icons.Plus, "在 ${g.title} 里新建", tint = c.fg3, size = 18.dp, onClick = onNew)
    }
}

@Composable
private fun SearchBar(state: HomeState) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    Row(Modifier.fillMaxWidth().height(52.dp).clip(R.pill).background(c.surface).border(1.dp, c.line2, R.pill).padding(start = 18.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Ic(Icons.Search, 19.dp, c.fg3)
        Box(Modifier.weight(1f).padding(horizontal = 12.dp)) { Plain(state.query, { state.query = it }, "搜标题和聊天内容", Modifier.focusRequester(focus), T.body) }
        IconBtn(Icons.Close, "结束搜索", size = 19.dp) { state.endSearch() }
    }
}

/** 第一次连接时列表的占位 */
@Composable
private fun Skeleton() = Column(Modifier.padding(horizontal = 14.dp, vertical = 20.dp).semantics { contentDescription = "正在读取会话" }, Arrangement.spacedBy(26.dp)) {
    listOf(.62f, .8f, .5f, .7f, .56f, .74f).forEach { w ->
        Column(verticalArrangement = Arrangement.spacedBy(9.dp)) { Box(Modifier.fillMaxWidth(w).height(14.dp).clip(R.sm).background(c.muted)); Box(Modifier.fillMaxWidth(w * .45f).height(10.dp).clip(R.sm).background(c.muted)) }
    }
}

@Composable
private fun SessionRow(model: AppModel, s: SessionItem, selected: Boolean, named: Boolean, onClick: () -> Unit, onLong: () -> Unit) {
    val mark = model.mark(s)
    val asked = if (mark == Mark.Ask) model.questions.first { it.sessionId == s.id } else null
    val project = model.projectName(s).takeIf { named }
    val said = when (mark) { Mark.Ask -> if (asked!!.sensitive) "等你确认" else "等你回答"; Mark.Running -> "运行中"; Mark.Unread -> "未读"; Mark.None -> "" }
    Row(
        Modifier.fillMaxWidth().clip(R.box).background(if (selected) c.muted else Color.Transparent).combinedClickable(onLongClickLabel = "会话操作", onLongClick = onLong, onClick = onClick, role = Role.Button)
            .semantics { if (said.isNotEmpty()) stateDescription = said }.heightIn(min = if (named) 64.dp else 52.dp).padding(horizontal = 14.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Text(s.label, style = T.row, fontWeight = if (mark == Mark.Unread || mark == Mark.Ask) FontWeight.Medium else FontWeight.Normal, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val detail = if (asked != null) listOfNotNull(said, askTitle(asked)) else listOfNotNull(project?.ifEmpty { null }, s.lastReply?.text?.takeIf { mark == Mark.Unread }?.replace('\n', ' ')?.trim()?.ifEmpty { null })
            if (detail.isNotEmpty()) Text(detail.joinToString(" · "), color = if (asked != null) c.askText else c.fg3, style = T.small, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.width(12.dp))
        when (mark) {
            Mark.Ask -> Dot(c.ask)
            Mark.Running -> Spinner(14.dp)
            Mark.Unread -> { Text(ago(s.at), color = c.fg3, style = T.tiny); Spacer(Modifier.width(8.dp)); Dot(c.accent) }
            Mark.None -> Text(ago(s.archivedAt ?: s.at), color = c.fg3, style = T.tiny, maxLines = 1)
        }
    }
}

@Composable
private fun Dot(color: Color) = Box(Modifier.size(9.dp).background(color, CircleShape))

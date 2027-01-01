package com.yudatoux.yan.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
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
fun Home(model: AppModel, state: HomeState, wide: Boolean, onOpen: (String) -> Unit, onNew: (String?) -> Unit, onMenu: (SessionItem, Spot) -> Unit, onSettings: () -> Unit, onComputers: (Spot) -> Unit) {
    var hits by remember { mutableStateOf<List<SearchHit>?>(null) }
    var looking by remember { mutableStateOf(false) }
    var filter by remember { mutableStateOf(false) }
    val sorter = remember { Spot() }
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

    Box(Modifier.fillMaxSize().background(c.bg)) {
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(if (wide) WindowInsetsSides.Top + WindowInsetsSides.Start else WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
            if (state.archived) Row(Modifier.height(BAR).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                RoundBtn(Icons.Back, "返回") { state.archived = false }
                Text("已归档", Modifier.weight(1f).padding(start = 6.dp), style = T.title)
            } else HomeHeader(model, onComputers, onSettings)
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
            LazyColumn(Modifier.weight(1f).fillMaxWidth().topFade(c.bg, state.list::scrolled), state.list, contentPadding = PaddingValues(start = 8.dp, end = 8.dp, bottom = bottom + 100.dp)) {
                // 按项目排时第一组标题是项目名，排列方式另起一行放
                val first = groups.firstOrNull()
                val shared = first != null && !first.project
                if (q.isEmpty() && !state.archived && model.sessions.isNotEmpty()) item(key = "sort", contentType = "sort") {
                    Row(Modifier.fillMaxWidth().height(36.dp).padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(if (shared) first.title else if (first != null) "项目" else "", Modifier.weight(1f), c.fg3, style = T.small)
                        Box(Modifier.spot(sorter).size(45.dp, 36.dp).wrapContentSize(unbounded = true)) { IconBtn(Icons.Filter, "排列方式", tint = c.fg3, size = 19.dp) { filter = true } }
                    }
                }
                groups.forEach { g ->
                    val closed = g.project && state.closed[g.key] == true
                    if (g.title.isNotEmpty() && !(shared && g === first)) item(key = "g:${g.key}", contentType = "group") {
                        val target = g.projectId?.takeIf { id -> model.projects.any { it.id == id } }
                        GroupHead(g, closed, { state.closed[g.key] = !closed }, target?.let { id ->
                            { if (model.projects.any { it.id == id }) onNew(id) }
                        })
                    }
                    if (closed) return@forEach
                    val limit = if (g.project && state.full[g.key] != true && g.items.size > PER_PROJECT + 1) PER_PROJECT else g.items.size
                    items(g.items.take(limit), key = { it.id }, contentType = { "row" }) { s ->
                        SessionRow(model, s, wide && s.id == model.sessionId, !wide && model.mark(s) == Mark.Ask, named, { onOpen(s.id) }) { haptic.performHapticFeedback(HapticFeedbackType.LongPress); onMenu(s, it) }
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
        val base = c.bg
        if (!model.unauthorized) Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Brush.verticalGradient(0f to base.copy(alpha = 0f), .3f to base.copy(alpha = .94f), 1f to base)).windowInsetsPadding(bottomBar()).padding(start = 8.dp, end = 8.dp, top = 28.dp, bottom = if (wide) GUTTER + 10.dp else bottomGap())) {
            // 没有归属的提问，和归属会话不在列表里的提问，没有哪一行能标出来：直接放在首页回答
            val loose = model.questions.filter { ask -> ask.sessionId?.let { id -> model.liveIndex && model.sessions.none { it.id == id } } ?: !wide }
            if (loose.isNotEmpty()) AskDock(model, loose, hasComposer = false) else if (state.searching) SearchBar(state) else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Float(Modifier.weight(1f), { onNew(null) }) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 18.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { Ic(Icons.Plus, 20.dp); Text("新任务", style = T.row, fontWeight = FontWeight.Medium) }
                }
                Float(Modifier.width(54.dp), { state.searching = true }) { Ic(Icons.Search, 20.dp, label = "搜索") }
            }
        }
    }
    if (filter) Panel(sorter, "排列方式", { filter = false }) {
        listOf(false to "按状态", true to "按项目").forEach { (key, label) -> Row2(label, trailing = { if (key == model.grouped) Ic(Icons.Check, 18.dp, c.accentText, "已选") }) { filter = false; model.changeGrouped(key) } }
        PanelLine()
        val old = model.sessions.count { it.archivedAt != null }
        Row2("已归档", icon = Icons.Archive, trailing = { Note("$old") }) { filter = false; state.archived = true }
    }
}

/** 列表底下浮着的按钮 */
@Composable
private fun Float(modifier: Modifier, onClick: () -> Unit, content: @Composable () -> Unit) {
    val touch = remember { MutableInteractionSource() }
    On(Plane.Lift) { Box(modifier.height(54.dp).sink(touch).lifted(R.xl, c.dark).clip(R.xl).background(c.surface).clickable(touch, ripple(), role = Role.Button, onClick = onClick), Alignment.Center) { content() } }
}

/** 电脑名就是这一页的标题，点它换电脑。标志右上角的点是连接状态：绿点已连接，转圈在连，红点连不上 */
@Composable
private fun HomeHeader(model: AppModel, onComputers: (Spot) -> Unit, onSettings: () -> Unit) = Row(Modifier.fillMaxWidth().height(BAR).padding(start = 8.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
    val spot = remember { Spot() }
    val bad = model.unauthorized || model.stalled
    val open = model.link == Link.Open && !bad
    val said = if (bad) "连不上" else if (open) "已连接" else "正在连接"
    Box(Modifier.weight(1f)) {
        Row(Modifier.spot(spot).height(48.dp).clip(R.row).clickable(role = Role.Button, onClickLabel = "切换电脑") { onComputers(spot) }.semantics { stateDescription = said }.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Box {
                Logo(22.dp)
                Box(Modifier.align(Alignment.TopEnd).offset(5.dp, (-3).dp).size(13.dp).background(c.bg, CircleShape), Alignment.Center) {
                    if (open || bad) Dot(if (bad) c.fail else c.ok) else Spinner(9.dp, c.fg3)
                }
            }
            Text(model.connection?.computerName.orEmpty(), Modifier.weight(1f, false).padding(start = 14.dp, end = 5.dp), style = T.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Ic(Icons.Down, 14.dp, c.fg3)
        }
    }
    IconBtn(Icons.Settings, "设置", tint = c.fg, onClick = onSettings)
}

@Composable
private fun Head(text: String) = Text(text, Modifier.padding(start = 12.dp, top = 20.dp, bottom = 6.dp), c.fg3, style = T.small)

@Composable
private fun GroupHead(g: HomeGroup, closed: Boolean, onToggle: () -> Unit, onNew: (() -> Unit)?) {
    if (!g.project) return Head(g.title)
    Row(Modifier.padding(top = 10.dp).fillMaxWidth().heightIn(min = 48.dp).clip(R.ctl).clickable(role = Role.Button, onClick = onToggle).semantics { stateDescription = if (closed) "已收起" else "已展开" }.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Ic(Icons.Folder, 16.dp, c.fg3)
            Text(g.title, Modifier.weight(1f, false).padding(horizontal = 9.dp), c.fg2, style = T.small, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Ic(if (closed) Icons.Right else Icons.Down, 13.dp, c.fg3)
        }
        if (onNew != null) IconBtn(Icons.Plus, "在 ${g.title} 里新建", tint = c.fg3, size = 18.dp, onClick = onNew)
    }
}

@Composable
private fun SearchBar(state: HomeState) = On(Plane.Lift) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    Row(Modifier.fillMaxWidth().height(54.dp).lifted(R.xl, c.dark).clip(R.xl).background(c.surface).padding(start = 18.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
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

/** raised：单栏时把等你处理的那几条垫起来，一眼看得到 */
@Composable
private fun SessionRow(model: AppModel, s: SessionItem, selected: Boolean, raised: Boolean, named: Boolean, onClick: () -> Unit, onLong: (Spot) -> Unit) {
    val spot = remember { Spot() }
    val mark = model.mark(s)
    val asked = if (mark == Mark.Ask) model.questions.first { it.sessionId == s.id } else null
    val project = model.projectName(s).takeIf { named }
    val said = when (mark) { Mark.Ask -> if (asked!!.sensitive) "等你确认" else "等你回答"; Mark.Running -> "运行中"; Mark.Unread -> "未读"; Mark.None -> "" }
    Row(
        Modifier.spot(spot).fillMaxWidth().then(if (selected || raised) Modifier.lifted(R.box, c.dark).clip(R.box).background(c.surface) else Modifier.clip(R.box)).combinedClickable(onLongClickLabel = "会话操作", onLongClick = { onLong(spot) }, onClick = onClick, role = Role.Button)
            .semantics { if (said.isNotEmpty()) stateDescription = said }.heightIn(min = if (named) 66.dp else 54.dp).padding(horizontal = 12.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f), Arrangement.spacedBy(1.dp)) {
            Text(s.label, style = T.row, fontWeight = if (mark == Mark.Unread || mark == Mark.Ask) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val detail = if (asked != null) listOfNotNull(said, askTitle(asked)) else listOfNotNull(project?.ifEmpty { null }, s.lastReply?.text?.takeIf { mark == Mark.Unread }?.replace('\n', ' ')?.trim()?.ifEmpty { null })
            if (detail.isNotEmpty()) Text(detail.joinToString(" · "), color = if (asked != null) c.askText else c.fg3, style = T.small, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.width(12.dp))
        when (mark) {
            Mark.Ask -> Dot(c.ask)
            Mark.Running -> Pixels("work")
            Mark.Unread -> { Text(ago(s.at), color = c.fg3, style = T.small); Spacer(Modifier.width(8.dp)); Dot(c.accent) }
            Mark.None -> Text(ago(s.archivedAt ?: s.at), color = c.fg3, style = T.small, maxLines = 1)
        }
    }
}

@Composable
private fun Dot(color: Color) = Box(Modifier.size(9.dp).background(color, CircleShape))

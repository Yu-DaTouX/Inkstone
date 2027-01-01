package com.yudatoux.yan.mobile.ui

import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.*
import com.yudatoux.yan.mobile.data.ReadingPoint
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal sealed interface Step { class Think(val text: String) : Step; class Tool(val messageId: String, val call: ToolCall) : Step }
internal sealed interface Item {
    val key: String
    class User(val m: Message) : Item { override val key get() = "u:${sendKeyOf(m)}" }
    class Body(val m: Message) : Item { override val key get() = "b:${sendKeyOf(m)}" }
    class Work(val id: String, val steps: List<Step>, val live: Boolean) : Item { override val key get() = "w:$id" }
    class End(val m: Message, val text: String, val model: String) : Item { override val key get() = "e:${sendKeyOf(m)}" }
    class Shell(val m: Message) : Item { override val key get() = "s:${sendKeyOf(m)}" }
    class Info(val m: Message) : Item { override val key get() = "i:${sendKeyOf(m)}" }
}

// 旧版电脑和本机阅读缓存没有 hostNotice 标记。只匹配用户侧的宿主格式，不过滤回复中的引用。
internal fun Message.isHostNotice(): Boolean {
    if (role != "user") return false
    if (hostNotice) return true
    val body = text?.trim() ?: return false
    return (body.startsWith("[砚宿主通知：") && body.substringBefore('\n').contains(']')) ||
        body.startsWith("[循环恢复 · 自动继续") || body.startsWith("[模型错误恢复 · 自动继续") ||
        body.startsWith("[额度换号 · 自动继续") || body.startsWith("[Auto-continue 1/1]") ||
        body == "额度已恢复，请从上一轮中断的地方继续完成任务。" ||
        (body.startsWith("【宿主提示】") && body.contains("不要再调用任何工具，立刻用已有的资料交出结论")) ||
        (body.startsWith("<subagent-notification id=\"") && (body.endsWith("</subagent-notification>") ||
            body.endsWith("这是宿主自动发出的通知，不是用户的新消息：请据此继续原任务或汇总结果，不要复述本通知。")))
}

/** 一轮回复里的思考和工具收成一条，正文按出现顺序留在外面 */
internal fun arrange(messages: List<Message>, running: Boolean, models: List<Model>): List<Item> {
    val out = ArrayList<Item>()
    var steps = ArrayList<Step>()
    var stepId = ""
    var last: Message? = null
    val said = StringBuilder()
    var modelName = ""
    fun flush(live: Boolean = false) { if (steps.isNotEmpty()) { out += Item.Work(stepId, steps, live); steps = ArrayList() } }
    fun end(live: Boolean) {
        flush(live)
        last?.let { if (!live) out += Item.End(it, said.toString().trim(), modelName) }
        last = null; said.clear(); modelName = ""
    }
    for (m in messages) when (m.role) {
        "assistant", "toolResult" -> {
            val previous = last
            if (previous != null && (previous.isError || !previous.error.isNullOrEmpty() ||
                    (previous.role == "assistant" && previous.toolCalls.isNullOrEmpty() && !previous.text.isNullOrBlank()))) {
                end(false)
            }
            last = m
            m.model?.trim()?.ifEmpty { null }?.let { id -> modelName = models.find { it.key == id || (it.id == id && (m.provider == null || m.provider == it.provider)) }?.label ?: id }
            if (!m.thinking.isNullOrBlank()) { if (steps.isEmpty()) stepId = m.id; steps += Step.Think(m.thinking.trim()) }
            if (!m.text.isNullOrBlank() || m.failure != null || !m.images.isNullOrEmpty() || !m.artifacts.isNullOrEmpty()) { flush(); out += Item.Body(m); if (!m.text.isNullOrBlank()) said.append(m.text.trim()).append("\n\n") }
            m.toolCalls.orEmpty().forEach { if (steps.isEmpty()) stepId = "${m.id}/${it.id}"; steps += Step.Tool(m.id, it) }
        }
        else -> if (!m.isHostNotice()) { end(false); out += when { m.role == "user" -> Item.User(m); m.bash != null -> Item.Shell(m); else -> Item.Info(m) } }
    }
    end(running)
    return out
}

/** 阅读位置。放在页面外层：横竖屏切换会换一套布局，从成果页返回会重建聊天页，都不该丢位置 */
class ChatScroll {
    val list = LazyListState()
    var follow by mutableStateOf(false)
    var restored by mutableStateOf(false)
    var outline by mutableStateOf(false)
}

// 旧页的开头可能是半组思考步骤，接上前一页后会并成另一条 Work，改用下一行反推。
internal fun List<Item>.anchorIndex(first: String, second: String?): Int {
    val index = indexOfFirst { it.key == first }
    if (index >= 0 || !first.startsWith("w:") || second == null) return index
    val previous = indexOfFirst { it.key == second } - 1
    return if (getOrNull(previous) is Item.Work) previous else -1
}

internal fun List<Item>.userIndex(id: String, hasMore: Boolean): Int? =
    indexOfFirst { it is Item.User && it.m.id == id }.takeIf { it >= 0 }?.let { it + if (hasMore) 1 else 0 }

@Composable
internal fun MessageList(model: AppModel, scroll: ChatScroll, modifier: Modifier, space: DockSpace, inset: Dp, detail: SubagentReader? = null, onChanges: () -> Unit, onArtifact: (Artifact) -> Unit) {
    val sid = model.sessionId.takeIf { detail == null }
    fun history() = detail?.page ?: model.history
    fun livePage() = detail?.ready ?: model.livePage
    fun loadingMore() = detail?.older ?: model.loadingMore
    suspend fun loadEarlier() = detail?.loadEarlier() ?: model.loadEarlier()
    val running = detail?.running ?: model.running
    val pointReady = detail != null || model.pointReady
    val messages = history().messages
    val rows = remember(messages, running, model.models.models) { arrange(messages, running, model.models.models) }
    val lastEnd = remember(rows) { rows.lastOrNull { it is Item.End } }
    val list = scroll.list
    val scope = rememberCoroutineScope()
    var viewing by remember(list) { mutableStateOf<ImageBitmap?>(null) }
    val last = messages.lastOrNull { !it.isHostNotice() }
    val pair = model.pair.takeIf { detail == null }
    val sweep = remember(last?.id, pair?.quote) { Animatable(0f) }
    val ink = pair?.let { Ink(it.quote, inkColor(model.suggestionInk), sweep) }
    val owner = model.connection?.id
    LaunchedEffect(list, pointReady, rows.isNotEmpty()) {
        if (!pointReady || rows.isEmpty() || scroll.restored) return@LaunchedEffect
        val point = model.point.takeIf { detail == null }
        val row = rows.indexOfFirst { it.key == point?.key }
        if (point != null && row >= 0) list.scrollToItem(row + (if (history().hasMore) 1 else 0), point.offset)
        else scroll.follow = true
        scroll.restored = true
    }
    LaunchedEffect(list, scroll.restored, scroll.follow, model.foreground, model.unreadRuns, sid in model.unread, model.cached, model.loadingHistory) {
        if (model.foreground && scroll.restored && scroll.follow && !model.cached && !model.loadingHistory && owner != null && sid != null) {
            delay(250)
            if (!list.canScrollForward && !list.isScrollInProgress) model.readVisible(owner, sid)
        }
    }
    LaunchedEffect(list, scroll.restored) {
        if (!scroll.restored || owner == null || sid == null) return@LaunchedEffect
        snapshotFlow {
            val first = list.layoutInfo.visibleItemsInfo.firstOrNull { it.index == list.firstVisibleItemIndex }
            val key = first?.key as? String
            val point = if (list.canScrollForward && key != null && key != "more") ReadingPoint(key, list.firstVisibleItemScrollOffset) else null
            (!list.isScrollInProgress && first != null && !scroll.follow) to point
        }.collect { (idle, point) ->
            if (idle) model.savePoint(owner, sid, point)
            else if (scroll.follow && !list.canScrollForward) model.savePoint(owner, sid, null)
        }
    }

    // 手指一拖就停止跟随，停在底部附近再恢复；键盘弹出、审批卡出现、新内容到达都会改变布局，一律重新贴底
    LaunchedEffect(list) { list.interactionSource.interactions.filterIsInstance<DragInteraction.Start>().collect { scroll.follow = false } }
    LaunchedEffect(list) { snapshotFlow { scroll.restored && !list.isScrollInProgress && !list.canScrollForward }.collect { if (it) scroll.follow = true } }
    LaunchedEffect(list) {
        // 正文在固定的「正在处理」上方增长时，末行序号和高度不变，但列表又可以往下滚了。
        snapshotFlow {
            if (scroll.follow && !list.isScrollInProgress && list.canScrollForward) list.layoutInfo else null
        }.collect { layout ->
            if (layout != null && layout.totalItemsCount > 0 && scroll.follow && !list.isScrollInProgress) {
                list.scrollToItem(layout.totalItemsCount - 1, Int.MAX_VALUE / 2)
            }
        }
    }
    var jump by remember(list) { mutableStateOf<String?>(null) }
    var failedBefore by remember(list) { mutableStateOf<String?>(null) }
    LaunchedEffect(list) {
        // 只观察进入顶部的动作；游标更新和 loadingMore 复位发生在列表重新布局之前。
        snapshotFlow { scroll.restored && !scroll.follow && list.firstVisibleItemIndex <= 2 }.collect { nearTop ->
            val before = history().nextBefore
            if (nearTop && livePage() && history().hasMore && !loadingMore() && !scroll.outline &&
                jump == null && before != null && before != failedBefore && !loadEarlier()) failedBefore = before
        }
    }
    // 当尾页只有宿主提示时，列表没有可用于恢复位置的行。
    LaunchedEffect(list, rows.isEmpty(), history().nextBefore, livePage()) {
        if (livePage() && rows.isEmpty() && history().hasMore && !loadingMore() && !scroll.outline && !scroll.restored) {
            val before = history().nextBefore
            if (before != null && before != failedBefore && !loadEarlier()) failedBefore = before
        }
    }

    // 普通行由 LazyColumn 按 key 锚定；停在分页按钮时，它的 key 没变，需改为锚定上一页首条。
    val firstKey = rows.firstOrNull()?.key
    val secondKey = rows.getOrNull(1)?.key
    var knownFirst by remember(list) { mutableStateOf(firstKey) }
    var knownSecond by remember(list) { mutableStateOf(secondKey) }
    LaunchedEffect(list, firstKey, secondKey, jump) {
        val previous = knownFirst
        val next = knownSecond
        knownFirst = firstKey
        knownSecond = secondKey
        val target = jump
        if (target != null) {
            val index = rows.userIndex(target, history().hasMore)
            if (index != null) {
                scroll.follow = false
                scroll.restored = true
                list.scrollToItem(index)
            }
            jump = null
        } else if (previous != null && previous != firstKey && !scroll.follow && list.firstVisibleItemIndex <= 1) {
            val at = rows.anchorIndex(previous, next)
            if (at > 0) {
                val header = if (history().hasMore) 1 else 0
                val offset = if (list.firstVisibleItemIndex == 1) list.firstVisibleItemScrollOffset else 0
                list.scrollToItem(at + header, offset)
            }
        }
    }
    if (scroll.outline) {
        val start = list.firstVisibleItemIndex - if (model.history.hasMore) 1 else 0
        val current = if (scroll.follow) rows.lastIndex else start.coerceAtMost(rows.lastIndex)
        val active = (current downTo 0).firstNotNullOfOrNull { (rows[it] as? Item.User)?.m?.id }
        OutlineSheet(model, active, { scroll.outline = false }) { id ->
            jump = id
            scroll.outline = false
        }
    }

    val empty = rows.isEmpty() && !history().hasMore
    val phase = if (detail != null) null else if (model.sessionState?.isCompacting == true) "正在压缩上下文…" else model.runner?.phase
    Box(modifier) {
        when {
            empty && (detail?.let { !it.ready } ?: (model.loadingHistory || !pointReady)) -> Loading()
            empty && running -> Row(Modifier.fillMaxSize().padding(space).padding(24.dp), Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally), Alignment.CenterVertically) { Pixels("awaitReply"); Note(phase ?: "正在处理…") }
            empty && !livePage() -> Box(Modifier.fillMaxSize().padding(space), Alignment.Center) { Btn("重新读取") { model.retry() } }
            empty -> Column(Modifier.fillMaxSize().padding(space).padding(32.dp), Arrangement.Center, Alignment.CenterHorizontally) {
                Logo(40.dp, c.fg3); Text("还没有内容", Modifier.padding(top = 16.dp), c.fg2)
            }
            else -> LazyColumn(Modifier.fillMaxSize().topFade(c.bg, list::scrolled, inset), list, contentPadding = remember(space, inset) { object : PaddingValues by PaddingValues(start = 18.dp, end = 18.dp, top = inset + 12.dp) { override fun calculateBottomPadding() = space.calculateBottomPadding() + 20.dp } }, horizontalAlignment = Alignment.CenterHorizontally) {
                if (history().hasMore) item(key = "more") {
                    Box(Modifier.fillMaxWidth().height(56.dp), Alignment.Center) {
                        if (loadingMore()) Spinner()
                        else Btn(if (failedBefore != null && failedBefore == history().nextBefore) "加载失败，点此重试" else "加载更早的消息") {
                            scope.launch {
                                val before = history().nextBefore
                                failedBefore = if (loadEarlier()) null else before
                            }
                        }
                    }
                }
                items(rows, key = { it.key }, contentType = { it::class }) { row ->
                    // 复制、模型、用时这一行属于上面那条回复，贴着它
                    Box(Modifier.widthIn(max = 764.dp).fillMaxWidth().padding(top = if (row is Item.End) 0.dp else 7.dp, bottom = 7.dp)) {
                        when (row) {
                            is Item.User -> UserBubble(model, row.m) { viewing = it }
                            is Item.Body -> Body(model, row.m, ink.takeIf { row.m === last }, onArtifact) { viewing = it }
                            is Item.Work -> Work(model, row) { viewing = it }
                            // 卡片挂在这一行里而不是单独占一行：大纲跳转和阅读位置都按行号算
                            is Item.End -> Column { End(row); if (detail == null && row === lastEnd) model.changes?.takeIf { it.total > 0 && !model.cached }?.let { ChangesCard(it, onChanges) } }
                            is Item.Shell -> Code("$ ${row.m.bash!!.command}\n${row.m.text.orEmpty()}".trimEnd(), if (row.m.bash.cancelled) "命令 · 已取消" else row.m.bash.exitCode?.let { "命令 · 退出码 $it" } ?: "命令")
                            is Item.Info -> if (!row.m.text.isNullOrBlank()) Note(row.m.text)
                        }
                    }
                }
                if (running && (phase != null || rows.lastOrNull().let { it !is Item.Work || !it.live })) item(key = "live") { Row(Modifier.widthIn(max = 764.dp).fillMaxWidth().padding(vertical = 8.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                    val packing = detail == null && (model.sessionState?.isCompacting == true || model.runner?.compacting == true)
                    Pixels(held(if (packing) "compacting" else if (rows.lastOrNull() is Item.Body) "reply" else "awaitReply")); Note(phase ?: "正在处理…")
                } }
            }
        }
        if (!scroll.follow && list.canScrollForward) Surface(
            { scroll.follow = true; scope.launch { list.scrollToItem(Int.MAX_VALUE / 2) } }, Modifier.align(Alignment.BottomEnd).padding(space).padding(end = 14.dp, bottom = 12.dp).size(44.dp).lifted(R.ctl, c.dark, high = true), shape = R.ctl, color = c.on(Plane.Lift).surface
        ) { Box(contentAlignment = Alignment.Center) { Ic(Icons.ToEnd, 18.dp, c.fg2, "回到最新") } }
    }
    viewing?.let { ImageViewer(it) { viewing = null } }
}

/** 历史还没到时按对话的样子占位，不转圈 */
@Composable
private fun Loading() {
    var show by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { delay(200); show = true }
    if (show) Column(Modifier.fillMaxSize().padding(horizontal = 18.dp, vertical = 20.dp).semantics { contentDescription = "正在读取对话" }, Arrangement.spacedBy(14.dp)) {
        Box(Modifier.align(Alignment.End).fillMaxWidth(.62f).height(46.dp).clip(R.xl).background(c.muted))
        Spacer(Modifier.height(6.dp))
        listOf(.94f, .86f, .9f, .5f).forEach { Box(Modifier.fillMaxWidth(it).height(13.dp).clip(R.sm).background(c.muted)) }
    }
}

@Composable
private fun UserBubble(model: AppModel, m: Message, onImage: (ImageBitmap) -> Unit) = Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(6.dp), Alignment.End) {
    if (!m.qa.isNullOrEmpty()) Column(Modifier.widthIn(max = 480.dp).clip(R.xl).background(c.muted).padding(16.dp, 12.dp), Arrangement.spacedBy(8.dp)) {
        m.qa.forEach { Column { Note(it.question); Text(it.answer?.ifBlank { null } ?: "已跳过") } }
    } else if (!m.text.isNullOrBlank()) SelectionContainer {
        Text(m.text, Modifier.padding(start = 40.dp).clip(R.xl).background(c.muted).padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 12.dp), style = T.body)
    }
    Pictures(model, m.id, m.images, onImage)
    m.timestamp?.let { Text(clock(it), color = c.fg3, style = T.tiny) }
}

private fun clock(at: Double) = java.text.SimpleDateFormat(if (System.currentTimeMillis() - at < 86_400_000) "HH:mm" else "M月d日 HH:mm", java.util.Locale.CHINA).format(java.util.Date(at.toLong()))

@Composable
private fun Body(model: AppModel, m: Message, ink: Ink?, onArtifact: (Artifact) -> Unit, onImage: (ImageBitmap) -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
    if (!m.text.isNullOrBlank()) SelectionContainer { Markdown(m.text, ink = ink) }
    Pictures(model, m.id, m.images, onImage)
    m.artifacts.orEmpty().forEach { a ->
        Row(Modifier.fillMaxWidth().clip(R.xl).background(c.muted).clickable(enabled = !a.unavailable && a.previewable) { onArtifact(a) }.padding(16.dp, 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Ic(Icons.File, tint = c.accentText); Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) { Text(a.filename, maxLines = 1, overflow = TextOverflow.Ellipsis); Note(if (a.unavailable) "文件已不在" else if (a.previewable) "点按预览" else "请在电脑上打开") }
        }
    }
    m.failure?.let { Row(Modifier.fillMaxWidth().clip(R.ctl).background(c.failBg).padding(12.dp)) { Ic(Icons.Alert, 18.dp, c.fail); Spacer(Modifier.width(10.dp)); SelectionContainer { Text(it, color = c.fail, style = T.small) } } }
}

/** 工作区里还没提交的改动，点开看差异。电脑端只给得出整个会话的总数，所以只跟在最新一轮后面 */
@Composable
private fun ChangesCard(ch: Changes, onClick: () -> Unit) { val touch = remember { MutableInteractionSource() }; Row(
    Modifier.padding(top = 10.dp).fillMaxWidth().sink(touch).clip(R.xl).background(c.muted).clickable(touch, ripple(), role = Role.Button, onClickLabel = "查看改动", onClick = onClick).heightIn(min = 70.dp).padding(start = 12.dp, end = 16.dp, top = 12.dp, bottom = 12.dp),
    Arrangement.spacedBy(14.dp), Alignment.CenterVertically
) {
    Box(Modifier.size(46.dp).clip(R.ctl).background(c.bg), Alignment.Center) { Ic(Icons.Code, 20.dp) }
    Column(Modifier.weight(1f)) {
        Text("改了 ${ch.total} 个文件", style = T.item, fontWeight = FontWeight.SemiBold)
        if (ch.added + ch.removed > 0) Counts(ch.added, ch.removed)
    }
    Ic(Icons.Right, 16.dp, c.fg3)
} }

@Composable
private fun End(row: Item.End) {
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1500); copied = false } }
    Row(Modifier.heightIn(min = 24.dp), verticalAlignment = Alignment.CenterVertically) {
        // 图标自带的留白让出去，看得见的左边才和正文齐；点按范围仍是 48dp，盖在上下两边
        if (row.text.isNotEmpty()) Box(Modifier.offset(x = (-4).dp).size(20.dp, 24.dp).wrapContentSize(unbounded = true)) { IconBtn(if (copied) Icons.Check else Icons.Copy, "复制回复", size = 16.dp, tint = if (copied) c.ok else c.fg3) { clipboard.setText(AnnotatedString(row.text)); copied = true } }
        Text(listOfNotNull(row.model.ifEmpty { null }, row.m.elapsedMs?.takeIf { it > 0 }?.let(::span), row.m.timestamp?.let(::clock)).joinToString(" · "), color = c.fg3, style = T.tiny, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

private fun toolName(name: String) = when (name.lowercase()) {
    "read" -> "读取"; "write" -> "写入"; "edit", "multiedit" -> "修改"; "bash", "shell" -> "运行"; "grep", "search" -> "搜索"; "find", "glob", "ls" -> "查找"
    "web_search" -> "联网搜索"; "web_fetch" -> "打开网页"; "question" -> "提问"; "todos" -> "更新待办"; else -> name
}
private fun toolTitle(t: ToolCall) = (toolName(t.name) + " " + (t.arg("description").ifEmpty { t.arg("path", "file_path", "command", "pattern", "query", "url") }.ifEmpty { t.summary.orEmpty() })).trim()

@Composable
private fun Work(model: AppModel, row: Item.Work, onImage: (ImageBitmap) -> Unit) {
    var open by remember(row.id) { mutableStateOf(false) }
    val tools = row.steps.filterIsInstance<Step.Tool>()
    val current = tools.lastOrNull { it.call.state == "running" }
    val failed = tools.count { it.call.state == "error" }
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.clip(R.ctl).clickable { open = !open }.heightIn(min = 44.dp).padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (row.live) Pixels(held(current?.let { activityGroup(it.call) } ?: if (row.steps.lastOrNull() is Step.Think) "think" else "work")) else Ic(if (tools.isEmpty()) Icons.Brain else Icons.Tool, 16.dp, c.fg3)
            Text(
                when { current != null -> toolTitle(current.call); tools.isEmpty() -> if (row.live) "正在思考" else "思考过程"; row.live -> "正在处理 · ${tools.size} 步"; else -> workSummary(tools.map { it.call }) + if (failed > 0) "，$failed 步出错" else "" },
                Modifier.weight(1f, false).padding(horizontal = 10.dp), c.fg2, style = T.small, maxLines = 1, overflow = TextOverflow.Ellipsis
            )
            Ic(if (open) Icons.Down else Icons.Right, 14.dp, c.fg3)
        }
        if (open) Column(Modifier.padding(start = 26.dp)) {
            row.steps.forEach { step -> when (step) { is Step.Think -> SelectionContainer { Text(step.text, Modifier.padding(vertical = 6.dp), c.fg2, style = T.small) }; is Step.Tool -> ToolRow(step.call) } }
        }
        tools.forEach { t -> val list = t.call.images ?: t.call.imageIndexes?.map { ImageRef(index = it) }; if (!list.isNullOrEmpty()) Pictures(model, t.messageId, list, onImage) }
    }
}

@Composable
private fun ToolRow(t: ToolCall) {
    var open by remember(t.id) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().clip(R.ctl).clickable(role = Role.Button) { open = !open }.heightIn(min = 44.dp).padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            when (t.state) { "running" -> Spinner(13.dp); "error", "denied" -> Ic(Icons.Alert, 15.dp, c.fail, "出错"); "cancelled" -> Ic(Icons.Close, 15.dp, c.fg3); else -> Ic(Icons.Check, 15.dp, c.fg3) }
            Text(toolTitle(t), Modifier.weight(1f).padding(horizontal = 10.dp), c.fg2, style = T.small, maxLines = if (open) 4 else 1, overflow = TextOverflow.Ellipsis)
            when (t.state) { "denied" -> Note("已拒绝"); "cancelled" -> Note("已取消"); else -> if (t.startedAt != null && t.endedAt != null && t.endedAt - t.startedAt >= 1000) Note(span(t.endedAt - t.startedAt)) }
        }
        if (open) {
            val edits = remember(t.args) { editLines(t) }
            if (edits.isNotEmpty()) Column(Modifier.fillMaxWidth().padding(bottom = 6.dp).clip(R.box).background(c.muted).heightIn(max = 320.dp).verticalScroll(rememberScrollState())) { edits.take(200).forEach { DiffLine(it, gutter = false) } }
            val input = t.arg("command", "path", "file_path", "pattern", "query", "url")
            // 输出可能有几万行，只排版末尾一段
            val output = t.output.orEmpty().trimEnd().let { if (it.length > 6000) "…（前面的内容在电脑上看）\n" + it.takeLast(6000) else it }
            val hScroll = rememberScrollState()
            SelectionContainer {
                Text(
                    listOf(input, output).filter { it.isNotEmpty() }.joinToString("\n\n").ifEmpty { "没有输出" },
                    Modifier.fillMaxWidth().padding(bottom = 6.dp).clip(R.box).background(c.muted).heightIn(max = 320.dp)
                        .endFade(c.muted) { (hScroll.maxValue - hScroll.value).toFloat() }
                        .verticalScroll(rememberScrollState()).horizontalScroll(hScroll).padding(12.dp),
                    c.fg2, style = T.code, softWrap = false
                )
            }
        }
    }
}

// ---------- 图片 ----------

private val cache = object : LruCache<String, ImageBitmap>(48 * 1024 * 1024) { override fun sizeOf(key: String, value: ImageBitmap) = value.width * value.height * 4 }

fun decodeImage(bytes: ByteArray, max: Int = 2048): ImageBitmap? {
    val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, size)
    var sample = 1
    while (maxOf(size.outWidth, size.outHeight) / sample > max) sample *= 2
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })?.asImageBitmap()
}

@Composable
private fun Pictures(model: AppModel, messageId: String, images: List<ImageRef>?, onOpen: (ImageBitmap) -> Unit) {
    if (images.isNullOrEmpty()) return
    Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) { images.forEachIndexed { i, ref -> Picture(model, messageId, ref.index ?: i, onOpen) } }
}

@Composable
private fun Picture(model: AppModel, messageId: String, index: Int, onOpen: (ImageBitmap) -> Unit) {
    val client = model.client ?: return
    val sid = model.sessionId ?: return
    val key = "${client.connection.id}/$sid/$messageId/$index"
    var image by remember(key) { mutableStateOf(cache.get(key)) }
    var failed by remember(key) { mutableStateOf(false) }
    LaunchedEffect(key, failed) {
        if (image != null || failed) return@LaunchedEffect
        try {
            val made = withContext(Dispatchers.Default) { decodeImage(client.image(sid, messageId, index)) }
            if (made != null) { cache.put(key, made); image = made } else failed = true
        } catch (error: CancellationException) { throw error } catch (_: Exception) { failed = true }
    }
    val shape = R.box
    val shown = image
    if (shown != null) Image(shown, "图片，点按放大", Modifier.heightIn(max = 220.dp).widthIn(max = 280.dp).clip(shape).clickable { onOpen(shown) }, contentScale = ContentScale.Fit)
    else Box(Modifier.size(140.dp, 100.dp).clip(shape).background(c.muted).clickable(enabled = failed) { failed = false }, Alignment.Center) { if (failed) Note("点按重试") else Spinner() }
}

@Composable
fun ImageViewer(image: ImageBitmap, onClose: () -> Unit) = Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val state = rememberTransformableState { zoom, pan, _ -> scale = (scale * zoom).coerceIn(1f, 6f); offset = if (scale == 1f) Offset.Zero else offset + pan }
    Box(Modifier.fillMaxSize().background(Color.Black).transformable(state).pointerInput(Unit) { detectTapGestures(onDoubleTap = { scale = if (scale > 1f) 1f else 2.5f; offset = Offset.Zero }, onTap = { if (scale == 1f) onClose() }) }) {
        Image(image, "图片", Modifier.fillMaxSize().graphicsLayer { scaleX = scale; scaleY = scale; translationX = offset.x; translationY = offset.y }, contentScale = ContentScale.Fit)
        Box(Modifier.align(Alignment.TopEnd).safeDrawingPadding()) { IconBtn(Icons.Close, "关闭", tint = Color.White, onClick = onClose) }
    }
}

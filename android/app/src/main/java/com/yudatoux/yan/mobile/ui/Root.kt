package com.yudatoux.yan.mobile.ui

import android.Manifest
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.Notifier
import com.yudatoux.yan.mobile.core.Artifact
import com.yudatoux.yan.mobile.core.Link
import com.yudatoux.yan.mobile.core.SessionItem
import com.yudatoux.yan.mobile.core.Subagent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private sealed interface Page {
    data object Chat : Page
    data object Settings : Page
    data class Bench(val tab: String) : Page
    data class Diff(val run: Subagent) : Page
    data class View(val artifact: Artifact) : Page
}

@Composable
fun Root(model: AppModel) {
    Surface(Modifier.fillMaxSize(), color = c.bg, contentColor = c.fg) {
        if (model.client == null || model.pairing) {
            BackHandler(model.pairing) { model.pairing = false }
            PairScreen(model, if (model.pairing) ({ model.pairing = false }) else null)
            return@Surface
        }
        var pages by remember(model.connection?.id) { mutableStateOf(listOf<Page>(Page.Chat)) }
        val scroll = remember(model.connection?.id, model.sessionId) { ChatScroll() }
        val push = { page: Page -> pages = pages + page }
        val pop = { if (pages.size > 1) pages = pages.dropLast(1) }
        LaunchedEffect(model.noticeOpened) { if (model.noticeOpened > 0) pages = listOf(Page.Chat) }
        val context = LocalContext.current
        val permit = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { model.changeKeepAlive(it) }
        val keepAlive = { on: Boolean -> if (on && Build.VERSION.SDK_INT >= 33 && !Notifier.allowed(context)) permit.launch(Manifest.permission.POST_NOTIFICATIONS) else model.changeKeepAlive(on) }

        val home = { pages = listOf(Page.Chat) }
        Shell(model, pages.last() is Page.Chat, push, home) { left, onNew ->
            BackHandler(pages.size > 1) { pop() }
            AnimatedContent(pages, transitionSpec = {
                val dir = if (targetState.size >= initialState.size) 1 else -1
                (slideInHorizontally(tween(220)) { it / 6 * dir } + fadeIn(tween(180))) togetherWith (slideOutHorizontally(tween(220)) { -it / 6 * dir } + fadeOut(tween(120)))
            }, contentKey = { it.last() }, label = "page") { stack ->
                Box(Modifier.fillMaxSize().background(c.bg)) {
                    when (val page = stack.last()) {
                        is Page.Chat -> Chat(model, scroll, push, keepAlive, left, onNew)
                        is Page.Settings -> SettingsScreen(model, pop, keepAlive)
                        is Page.Bench -> Workbench(model, page.tab, pop) { push(Page.Diff(it)) }
                        is Page.Diff -> PatchScreen(model, page.run, pop)
                        is Page.View -> ArtifactScreen(model, page.artifact, pop)
                    }
                }
            }
        }
    }
}

@Composable
internal fun rememberSessionMenu(client: Any?) = remember(client) { mutableStateOf<SessionItem?>(null) }

/** 会话列表和页面怎么摆：宽屏（折叠屏内屏、平板、横屏）列表常驻，页面只换右边；窄屏列表收进抽屉 */
@Composable
private fun Shell(model: AppModel, onChat: Boolean, push: (Page) -> Unit, home: () -> Unit, content: @Composable (left: @Composable () -> Unit, onNew: () -> Unit) -> Unit) {
    val width = LocalConfiguration.current.screenWidthDp
    // 660 让 Fold 内屏竖持（约 707dp）也进双栏；再窄聊天区就比普通手机还挤了
    val wide = width >= 660
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    var menu by rememberSessionMenu(model.client.takeUnless { model.unauthorized })
    var newMenu by remember(model.client, model.unauthorized) { mutableStateOf(false) }
    var computers by remember { mutableStateOf(false) }
    val close = { scope.launch { drawer.close() }; Unit }
    val create = { if (model.projects.size > 1) newMenu = true else { model.newSession(model.projects.firstOrNull()?.id); home(); close() } }
    val sessions = @Composable {
        SessionList(model, onOpen = { model.openSession(it); home(); close() }, onNew = create, onMenu = { menu = it }, onSettings = { home(); push(Page.Settings); close() }, onComputers = { computers = true })
    }
    // 折叠、展开、转屏会在两种摆法之间切换，页面整体搬过去而不是重建
    val latest by rememberUpdatedState(content)
    val newSession by rememberUpdatedState(create)
    val isWide by rememberUpdatedState(wide)
    val page = remember { movableContentOf {
        latest({ if (isWide) Spacer(Modifier.width(10.dp)) else IconBtn(Icons.Menu, "会话列表") { focus.clearFocus(); scope.launch { drawer.open() } } }) { newSession() }
    } }
    LaunchedEffect(wide) { if (wide) drawer.snapTo(DrawerValue.Closed) }
    if (wide) {
        val side = paneWidth(model.sideWidth, width)
        Box {
            Row { Box(Modifier.width(side.dp)) { sessions() }; VerticalDivider(color = c.line); Box(Modifier.weight(1f)) { page() } }
            Splitter(Modifier.offset(x = (side - 14).dp), { model.dragSide(paneWidth(side + it, width)) }, { model.saveSide(null) }) { model.saveSide(model.sideWidth) }
        }
    }
    else {
        ModalNavigationDrawer({ ModalDrawerSheet(Modifier.widthIn(max = 340.dp), drawerContainerColor = c.side, windowInsets = WindowInsets(0)) { sessions() } }, drawerState = drawer, gesturesEnabled = onChat || drawer.isOpen, content = page)
        BackHandler(drawer.isOpen) { close() }
    }

    menu?.let { SessionMenu(model, it, push) { menu = null } }
    if (newMenu) Sheet("在哪个项目里新建", { newMenu = false }) { model.projects.forEach { p -> Row2(p.name.ifBlank { "未命名项目" }, icon = Icons.Folder) { newMenu = false; model.newSession(p.id); home(); close() } } }
    if (computers) Sheet("电脑", { computers = false }) {
        model.connections.forEach { conn -> Row2(conn.computerName, icon = Icons.Monitor, trailing = { if (conn.id == model.connection?.id) Ic(Icons.Check, 18.dp, c.accentText) }) { computers = false; if (conn.id != model.connection?.id) model.switchTo(conn.id) } }
        Row2("添加电脑", icon = Icons.Scan) { computers = false; model.pairing = true }
    }
}

/** 没拖过时按屏宽取 38%；聊天区至少留 320dp，和一台窄手机一样宽 */
private fun paneWidth(wanted: Float?, screen: Int): Float = (wanted ?: (screen * .38f).coerceIn(264f, 320f)).coerceIn(200f, screen - 320f)

/** 分隔条：看得见的线只有 1dp，可拖的范围 28dp。双击恢复默认宽度 */
@Composable
private fun Splitter(modifier: Modifier, onDrag: (Float) -> Unit, onReset: () -> Unit, onDone: () -> Unit) {
    val drag by rememberUpdatedState(onDrag)
    val done by rememberUpdatedState(onDone)
    val reset by rememberUpdatedState(onReset)
    var active by remember { mutableStateOf(false) }
    Box(modifier.width(28.dp).fillMaxHeight().semantics { contentDescription = "拖动调整左右宽度，双击恢复" }
        .pointerInput(Unit) { detectTapGestures(onDoubleTap = { reset() }) }
        .pointerInput(Unit) { detectHorizontalDragGestures({ active = true }, { active = false; done() }, { active = false; done() }) { change, dx -> change.consume(); drag(dx.toDp().value) } }, Alignment.Center) {
        Box(Modifier.size(4.dp, 32.dp).clip(CircleShape).background(if (active) c.accent else c.line2))
    }
}

@Composable
private fun Chat(model: AppModel, scroll: ChatScroll, push: (Page) -> Unit, keepAlive: (Boolean) -> Unit, left: @Composable () -> Unit, onNew: () -> Unit) {
    val focus = LocalFocusManager.current
    var menu by rememberSessionMenu(model.client.takeUnless { model.unauthorized })
    Column(Modifier.fillMaxSize().background(c.bg)) {
        TopBar(model.session?.label ?: "新会话", listOf(model.projectName(model.session), model.connection?.computerName.orEmpty()).filter { it.isNotEmpty() }.joinToString(" · "), left = left, right = {
            IconBtn(Icons.Plus, "新建会话") { onNew() }
            IconBtn(Icons.More, "更多", model.session != null) { focus.clearFocus(); menu = model.session }
        })
        Banner(model)
        MessageList(model, scroll, Modifier.weight(1f).fillMaxWidth()) { push(Page.View(it)) }
        Column(Modifier.widthIn(max = 800.dp).align(Alignment.CenterHorizontally).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal).union(bottomBar()))) {
            if (model.keepAlive == null && model.link == Link.Open && model.here.isEmpty()) KeepAliveAsk(keepAlive, model)
            AskDock(model)
            Composer(model)
        }
    }
    menu?.let { SessionMenu(model, it, push) { menu = null } }
}

@Composable
private fun KeepAliveAsk(onChoose: (Boolean) -> Unit, model: AppModel) = Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp).clip(R.box).background(c.muted).padding(16.dp)) {
    Text("锁屏时也提醒你？"); Note("有操作等你确认、任务做完时发通知。会有一条常驻通知保持连接。", Modifier.padding(top = 2.dp, bottom = 12.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Btn("不用", Modifier.weight(1f)) { model.changeKeepAlive(false) }; Btn("开启提醒", Modifier.weight(1.4f), Kind.Primary) { onChoose(true) } }
}

@Composable
private fun Banner(model: AppModel) {
    val away = model.elsewhere
    @Composable fun Line(text: String, action: String?, warn: Boolean, onClick: () -> Unit) = Row(Modifier.fillMaxWidth().background(if (warn) c.failBg else c.askBg).padding(start = 18.dp, end = 6.dp).heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f).padding(vertical = 8.dp), if (warn) c.fail else c.askText, style = T.small)
        if (action != null) TextButton(onClick) { Text(action, color = if (warn) c.fail else c.askText, style = T.small) }
    }
    when {
        model.unauthorized -> Line("配对已失效，请在电脑上重新生成二维码", "重新配对", true) { model.pairing = true }
        model.stalled -> Line("一直连不上电脑。请确认电脑开机、砚在运行", "重试", true) { model.retry() }
        model.cached -> Line("正在显示本机缓存，等待电脑同步", "刷新", false) { model.retry() }
        model.link == Link.Reconnecting -> Line("正在重连…", null, false) {}
        model.error.isNotEmpty() -> Line(model.error, "知道了", true) { model.error = "" }
    }
    if (away.isNotEmpty()) Line("另一个会话在等你操作" + if (away.size > 1) "（${away.size}）" else "", "去看看", false) { model.openSession(away.first().sessionId!!) }
}

@Composable
private fun SessionMenu(model: AppModel, s: SessionItem, push: (Page) -> Unit, onClose: () -> Unit) {
    var renaming by remember { mutableStateOf(false) }
    var ask by remember { mutableStateOf<Confirm?>(null) }
    val running = model.runners.any { it.sessionId == s.id && it.running }
    ask?.let { ConfirmDialog(it, onClose); return }
    if (renaming) { Rename(model, s, onClose); return }
    Sheet(s.label, onClose) {
        if (s.archivedAt == null) {
            if (s.id == model.sessionId) { Row2("工作台", "概览、活动、分支与配额", Icons.Panel) { onClose(); push(Page.Bench("overview")) } }
            Row2("重命名", icon = Icons.Edit) { renaming = true }
            Row2(if (s.pinned) "取消置顶" else "置顶", icon = Icons.Pin) { onClose(); model.pin(s.id, !s.pinned) }
            Row2("压缩上下文", if (model.compacting != null) "正在压缩…" else if (running) "任务完成后可用" else "把较早的对话整理成摘要，腾出上下文", Icons.Compress, enabled = !running && model.compacting == null) { onClose(); model.compact(s.id) }
            Row2("归档", if (running) "运行中的会话不能归档" else null, Icons.Archive, enabled = !running) { onClose(); model.archive(s.id, true) }
        } else {
            Row2("取消归档", icon = Icons.Restore) { onClose(); model.archive(s.id, false) }
            Row2("删除会话", icon = Icons.Trash, danger = true) { ask = Confirm("删除会话", "确定删除「${s.label}」吗？", "删除") { model.delete(s.id) } }
        }
    }
}

@Composable
private fun Rename(model: AppModel, s: SessionItem, onClose: () -> Unit) {
    var value by remember { mutableStateOf(TextFieldValue(s.label, TextRange(0, s.label.length))) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { focus.requestFocus() }
    AlertDialog(onClose, shape = R.xl, title = { Text("重命名", style = T.title) }, text = {
        Column { OutlinedTextField(value, { value = it }, Modifier.fillMaxWidth().focusRequester(focus), singleLine = true, shape = R.ctl); if (error.isNotEmpty()) Text(error, Modifier.padding(top = 6.dp), c.fail, style = T.small) }
    }, confirmButton = {
        TextButton({
            busy = true; error = ""
            scope.launch { try { model.rename(s.id, value.text.trim()); onClose() } catch (cause: CancellationException) { throw cause } catch (cause: Exception) { error = cause.message ?: "没有保存"; busy = false } }
        }, enabled = !busy && value.text.isNotBlank() && value.text.trim() != s.label) { Text("保存") }
    }, dismissButton = { TextButton(onClose) { Text("取消", color = c.fg2) } })
}

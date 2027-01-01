package com.yudatoux.yan.mobile.ui

import android.Manifest
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.core.SeekableTransitionState
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.rememberTransition
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.dp
import androidx.window.layout.WindowInfoTracker
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.Notifier
import com.yudatoux.yan.mobile.core.Artifact
import com.yudatoux.yan.mobile.core.Link
import com.yudatoux.yan.mobile.core.Reminder
import com.yudatoux.yan.mobile.core.RemoteClient
import com.yudatoux.yan.mobile.core.SessionItem
import com.yudatoux.yan.mobile.core.Subagent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private sealed interface Page {
    data object Home : Page
    data object New : Page
    data object Chat : Page
    data object Settings : Page
    data object HostSettings : Page
    data object Changes : Page
    data class Bench(val tab: String) : Page { val state = BenchState(tab) }
    data class Detail(val sid: String, val run: Subagent) : Page
    data class Diff(val run: Subagent) : Page
    data class View(val artifact: Artifact) : Page
}

private class Nav(val restored: Boolean = false) {
    var sideHidden by mutableStateOf(false)
    /** 菜单里点了「会话大纲」，会话页看到数字变了就打开 */
    var outline by mutableIntStateOf(0)
    var pages by mutableStateOf(listOf<Page>(Page.Home)); private set
    fun push(page: Page) { if (pages.last() != page) pages = pages + page }
    fun pop() { if (pages.size > 1) pages = pages.dropLast(1) }
    fun open(vararg page: Page) { pages = listOf(Page.Home) + page }
}

// 只保留路由，不保存问题、回答、命令、成果或补丁内容。会话对象仍由 AppModel 提供。
private fun navSaver(model: AppModel) = listSaver<Nav, String>(
    save = { nav ->
        listOf(model.connection?.id.orEmpty(), model.sessionId.orEmpty()) + nav.pages.mapNotNull {
            when (it) {
                Page.Home, is Page.Detail, is Page.Diff, is Page.View -> null
                Page.Chat -> "chat"
                Page.New -> "new"
                Page.Settings -> "settings"
                Page.HostSettings -> "host"
                Page.Changes -> "changes"
                is Page.Bench -> "bench:" + it.tab
            }
        }
    },
    restore = { saved ->
        if (saved[0] != model.connection?.id || saved[1] != model.sessionId.orEmpty()) null
        else Nav(restored = true).apply {
            saved.drop(2).forEach { route ->
                when (route) {
                    "chat" -> push(Page.Chat)
                    "new" -> if (model.composing) push(Page.New)
                    "settings" -> push(Page.Settings)
                    "host" -> push(Page.HostSettings)
                    "changes" -> push(Page.Changes)
                    else -> if (route.startsWith("bench:")) push(Page.Bench(route.substringAfter(':')))
                }
            }
        }
    }
)

/** 双栏时首页常驻左边，右边那一栏从会话（没有会话就是新任务）起算；看改动时改动自己占一栏，不进这个栈 */
private fun shown(pages: List<Page>, wide: Boolean, hasSession: Boolean): List<Page> {
    if (!wide) return pages
    val rest = pages.drop(1).filter { it != Page.Changes }
    return if (rest.firstOrNull().let { it == Page.Chat || it == Page.New }) rest else listOf(if (hasSession) Page.Chat else Page.New) + rest
}

@Composable
fun Root(model: AppModel) {
    Surface(Modifier.fillMaxSize(), color = c.bg, contentColor = c.fg) {
        val nav = rememberSaveable(model.connection?.id, saver = navSaver(model)) { Nav() }
        LaunchedEffect(nav) { if (nav.restored) model.loadQuestions(silent = true) }
        if (model.client == null || model.pairing) {
            BackHandler(model.pairing) { model.pairing = false }
            PairScreen(model, if (model.pairing) ({ model.pairing = false }) else null)
            return@Surface
        }
        val home = remember(model.connection?.id) { HomeState() }
        LaunchedEffect(model.navigation) {
            val request = model.takeNavigation() ?: return@LaunchedEffect
            when {
                request.quota -> nav.open(Page.Bench("quota"))
                model.composing -> nav.open(Page.New)
                model.sessionId != null -> nav.open(Page.Chat)
                else -> nav.open()
            }
        }
        // 新任务发出去、会话建好以后换到会话页
        LaunchedEffect(model.sessionId) {
            if ((nav.pages.last() as? Page.Detail)?.let { it.sid != model.sessionId } == true) nav.open(Page.Chat)
            if (model.sessionId != null) { if (nav.pages.last() == Page.New) nav.open(Page.Chat) }
            // 双栏里栈上没有 Chat，只查它的话，会话没了以后改动页、成果页会剩一片空白
            else if (nav.pages.last().let { it != Page.Home && it != Page.New && it != Page.Settings && it != Page.HostSettings && it != Page.Bench("quota") }) nav.open()
        }

        val screen = LocalConfiguration.current.screenWidthDp
        val context = LocalContext.current
        var crease by remember { mutableStateOf<IntRect?>(null) }
        // 660 让 Fold 内屏竖持（约 707dp）也进双栏；再窄聊天区就比普通手机还挤了。半折时上下分，不再左右分
        val roomy by rememberUpdatedState(screen >= 660)
        val wide = roomy && crease == null
        LaunchedEffect(context, nav) {
            WindowInfoTracker.getOrCreate(context).windowLayoutInfo(context).collect { info ->
                val now = tabletopCrease(info)
                // 双栏里右边本来就开着会话，折起来变单栏时接着看它，不退回列表。和 crease 同一次提交，中间不会闪一下首页
                if (now != null && crease == null && roomy && nav.pages.last() == Page.Home && model.sessionId != null) nav.open(Page.Chat)
                crease = now
            }
        }
        // 菜单跟着打开它的那台电脑：切换或撤权后不能再拿旧会话去操作
        var menu by remember { mutableStateOf<Triple<RemoteClient, SessionItem, Spot>?>(null) }
        val openMenu = { s: SessionItem, at: Spot -> menu = model.client?.let { Triple(it, s, at) } }
        var computers by remember { mutableStateOf<Spot?>(null) }
        val list = @Composable {
            Home(model, home, wide, onOpen = { model.openSession(it); nav.open(Page.Chat) }, onNew = { model.startNew(it); nav.open(Page.New) },
                onMenu = openMenu, onSettings = { nav.open(Page.Settings) }, onComputers = { computers = it })
        }
        val split = wide && nav.pages.last() == Page.Changes && model.sessionId != null
        val latestSplit by rememberUpdatedState(split)
        val latestList by rememberUpdatedState(list)
        val latestWide by rememberUpdatedState(wide)
        val latestCrease by rememberUpdatedState(crease)
        // 折叠、展开、转屏会在两种摆法之间切换，页面整体搬过去而不是重建
        val stage = remember(nav) { movableContentOf { Stage(model, nav, latestWide, latestSplit, latestCrease, openMenu, { computers = it }) { latestList() } } }
        CompositionLocalProvider(LocalRoomy provides wide) {
        if (split) {
            Row {
                Leaf(Modifier.width((screen * .4f).coerceIn(310f, 430f).dp), alone = true) { stage() }
                Box(Modifier.weight(1f)) { ChangesScreen(model, side = true) { nav.pop() } }
            }
            BackHandler { nav.pop() }
        } else if (wide && !nav.sideHidden) {
            val side = paneWidth(model.sideWidth, screen)
            Box {
                Row { Box(Modifier.width(side.dp)) { list() }; Leaf(Modifier.weight(1f)) { stage() } }
                Splitter(Modifier.offset(x = (side - 14 - GUTTER.value / 2).dp), side, screen, model::dragSide, model::saveSide) { nav.sideHidden = true }
            }
        } else if (wide) Leaf(Modifier.fillMaxSize(), alone = true) { stage() }
        else {
            // foundation 1.12.1 搬回无消费祖先的分支时会沿用 Leaf 的已消费值。
            // 在搬动范围外给单栏（含半折）一个零消费祖先，让重新挂接的节点读到当前值。
            Box(Modifier.consumeWindowInsets(WindowInsets(0))) { stage() }
        }

        menu?.takeIf { it.first === model.client && !model.unauthorized }?.let { (_, s, at) -> SessionMenu(model, s, at, nav, wide) { menu = null } }
        computers?.let { at -> Panel(at, "电脑", { computers = null }, 288.dp) {
            model.connections.forEach { conn ->
                val on = conn.id == model.connection?.id
                Row2(conn.computerName, if (on) linkText(model) else null, Icons.Monitor, trailing = { if (on) Ic(Icons.Check, 18.dp, c.accentText) }) { computers = null; if (!on) model.switchTo(conn.id) }
            }
            Row2("添加电脑", icon = Icons.Plus) { computers = null; model.pairing = true }
        } }
        }
    }
}

/** 双栏时纸和桌面边、纸和列表之间的缝 */
val GUTTER = 8.dp

/** 双栏时右边那一栏是摊在桌面上的一张圆角纸。alone 是左边没有列表，那一侧也要让开 */
@Composable
private fun Leaf(modifier: Modifier, alone: Boolean = false, content: @Composable () -> Unit) = Box(
    modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.End).union(WindowInsets.tappableElement.only(WindowInsetsSides.Bottom)))
        .then(if (alone) Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Start)) else Modifier)
        .padding(start = if (alone) GUTTER else 0.dp, end = GUTTER, bottom = GUTTER).consumeWindowInsets(PaddingValues(bottom = GUTTER)).clip(R.paper)
) { content() }

private fun linkText(model: AppModel) = when {
    model.unauthorized -> "配对已失效"
    model.stalled -> "连不上"
    model.link == Link.Open -> if (model.client?.tunnel?.via == "relay") "已连接 · 公网中继" else "已连接 · 内网直连"
    model.link == Link.Connecting -> "正在连接…"
    else -> "正在重连…"
}

/** 页面栈。返回手势拖到哪页面就跟到哪，松手才真的退；写法和官方 Navigation 的 NavHost 一致 */
@Composable
private fun Stage(model: AppModel, nav: Nav, wide: Boolean, split: Boolean, crease: IntRect?, onMenu: (SessionItem, Spot) -> Unit, onComputers: (Spot) -> Unit, home: @Composable () -> Unit) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    var requested by rememberSaveable { mutableStateOf(Reminder.Done) }
    val permit = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { model.changeReminder(requested, it) }
    val setReminder = { kind: Reminder, on: Boolean ->
        if (on && Build.VERSION.SDK_INT >= 33 && !Notifier.allowed(context)) {
            requested = kind
            permit.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else model.changeReminder(kind, on)
    }
    val scroll = remember(model.connection?.id, model.sessionId) { ChatScroll() }

    val outlined = remember { intArrayOf(nav.outline) }
    LaunchedEffect(nav.outline) { if (nav.outline != outlined[0]) { outlined[0] = nav.outline; scroll.outline = true } }

    val stack = shown(nav.pages, wide, model.sessionId != null)
    BackHandler(wide && nav.sideHidden && stack.size == 1) { nav.sideHidden = false }
    val sideButton = @Composable {
        if (split) RoundBtn(Icons.Menu, "展开会话列表") { nav.sideHidden = false; nav.pop() }
        else if (wide) RoundBtn(Icons.Menu, if (nav.sideHidden) "展开会话列表" else "收起会话列表") { nav.sideHidden = !nav.sideHidden }
    }
    val pop = { if (nav.pages.last() == Page.New) model.cancelNew(); nav.pop() }
    val state = remember { SeekableTransitionState(stack) }
    var progress by remember { mutableFloatStateOf(0f) }
    var dragging by remember { mutableStateOf(false) }
    PredictiveBackHandler(stack.size > 1) { events ->
        progress = 0f
        try { events.collect { dragging = true; progress = it.progress }; pop() } finally { dragging = false }
    }
    val leaveNew = if (wide && nav.pages.last() == Page.New && model.beforeNew != null) ({ model.cancelNew(back = true); if (model.sessionId != null) nav.open(Page.Chat) else nav.open() }) else null
    BackHandler(leaveNew != null) { leaveNew?.invoke() }
    val transition = rememberTransition(state, "page")
    if (dragging && stack.size > 1) LaunchedEffect(progress) { state.seekTo(progress, stack.dropLast(1)) }
    else LaunchedEffect(stack) {
        if (state.currentState != stack) { focus.clearFocus(); state.animateTo(stack) }
        else if (state.fraction > 0f) {
            // 手势中途取消：从停下的地方退回去
            animate(state.fraction, 0f, animationSpec = Motion.mid()) { value, _ -> launch { if (value > 0f) state.seekTo(value) else state.snapTo(stack) } }
        }
    }
    val line = c.line2
    transition.AnimatedContent(Modifier.fillMaxSize(), transitionSpec = {
        val from = initialState.size
        val to = targetState.size
        when {
            to > from -> ContentTransform(slideInHorizontally(Motion.slide()) { it }, slideOutHorizontally(Motion.slide()) { -it / 4 }, to.toFloat(), null)
            to < from -> ContentTransform(slideInHorizontally(Motion.slide()) { -it / 4 }, slideOutHorizontally(Motion.slide()) { it }, to.toFloat(), null)
            else -> ContentTransform(fadeIn(Motion.mid()), fadeOut(Motion.mid()), to.toFloat(), null)
        }
    }, contentKey = { it.last() }) { pages ->
        val moving = this.transition.isRunning
        val page = pages.last()
        // 会话是纸，列表、设置、改动这些卡片页是桌面。两页同色时滑动靠左缘一条细线分出层次
        On(if (page == Page.Chat || page == Page.New || page is Page.Detail) Plane.Paper else Plane.Desk) { Box(Modifier.fillMaxSize().background(c.bg).drawWithContent { drawContent(); if (moving) drawRect(line, Offset.Zero, Size(1.dp.toPx(), size.height)) }) {
            when (page) {
                Page.Home -> home()
                Page.New -> NewTask(model, Page.New in nav.pages, if (pages.size > 1) pop else leaveNew, onComputers, sideButton)
                Page.Chat -> Chat(model, scroll, nav, wide, crease, if (pages.size > 1) pop else null, onMenu, { setReminder(Reminder.Done, it) }, sideButton)
                Page.Settings -> SettingsScreen(model, pop, { nav.push(Page.HostSettings) }, setReminder)
                Page.HostSettings -> HostSettingsScreen(model, pop)
                Page.Changes -> ChangesScreen(model, onBack = pop)
                is Page.Bench -> Workbench(model, page.state, pop, { nav.push(Page.Changes) }, { nav.push(Page.Diff(it)) }) { sid, run -> nav.push(Page.Detail(sid, run)) }
                is Page.Detail -> if (model.sessionId == page.sid) SubagentScreen(model, page.sid, page.run, pop)
                is Page.Diff -> PatchScreen(model, page.run, pop)
                is Page.View -> ArtifactScreen(model, page.artifact, pop)
            }
        } }
    }
}

/** 没拖过时按屏宽取 38%；聊天区至少留 320dp，和一台窄手机一样宽 */
private fun paneWidth(wanted: Float?, screen: Int): Float = (wanted ?: (screen * .38f).coerceIn(280f, 340f)).coerceIn(240f, screen - 320f)

/** 分隔条：看得见的只有缝里的小把手，可拖的范围 28dp。双击恢复默认宽度 */
@Composable
private fun Splitter(modifier: Modifier, width: Float, screen: Int, drag: (Float) -> Unit, save: (Float?) -> Unit, collapse: () -> Unit) {
    val latest by rememberUpdatedState(width)
    var active by remember { mutableStateOf(false) }
    Box(modifier.width(28.dp).fillMaxHeight().semantics { contentDescription = "拖动调整左右宽度，双击恢复" }
        .pointerInput(Unit) { detectTapGestures(onDoubleTap = { save(null) }) }
        .pointerInput(screen) {
            var start = latest
            var wanted = latest
            detectHorizontalDragGestures(
                onDragStart = { active = true; start = latest; wanted = start },
                onDragEnd = {
                    active = false
                    if (wanted < 200f) { save(start); collapse() } else save(paneWidth(wanted, screen))
                },
                onDragCancel = { active = false; drag(start) }
            ) { change, dx ->
                change.consume()
                wanted += dx.toDp().value
                drag(paneWidth(wanted, screen))
            }
        }, Alignment.Center) {
        Box(Modifier.size(4.dp, 32.dp).clip(CircleShape).background(if (active) c.accent else c.fg.copy(alpha = .22f)))
    }
}

/** 上下文用了多少，数字就是百分比。点开看上下文和账号额度 */
@Composable
private fun UsageButton(model: AppModel) {
    val part = model.context?.percent ?: return
    val spot = remember { Spot() }
    var open by remember(model.sessionId) { mutableStateOf(false) }
    val track = c.line2
    val fill = if (part >= 85) c.fail else c.accent
    Box(Modifier.spot(spot).size(48.dp).clip(CircleShape).clickable(role = Role.Button) { open = true }.clearAndSetSemantics { contentDescription = "用量，上下文已用 ${part.toInt()}%"; role = Role.Button; onClick { open = true; true } }, Alignment.Center) {
        Canvas(Modifier.size(36.dp)) {
            val w = 3.dp.toPx()
            val box = Size(size.width - w, size.height - w)
            drawArc(track, 0f, 360f, false, Offset(w / 2, w / 2), box, style = Stroke(w))
            drawArc(fill, -90f, (3.6 * part).toFloat().coerceIn(0f, 360f), false, Offset(w / 2, w / 2), box, style = Stroke(w, cap = StrokeCap.Round))
        }
        Text("${part.toInt()}", style = T.tiny, fontWeight = FontWeight.SemiBold)
    }
    if (open) UsagePanel(model, spot) { open = false }
}

@Composable
private fun UsagePanel(model: AppModel, spot: Spot, onClose: () -> Unit) {
    LaunchedEffect(Unit) { model.loadQuota() }
    @Composable fun Line(name: String, percent: Int, note: String?, high: Boolean) = Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp)) {
        Row { Text(name, Modifier.weight(1f), style = T.item); Text("$percent%", style = T.item, fontWeight = FontWeight.SemiBold) }
        Box(Modifier.padding(vertical = 6.dp).fillMaxWidth().height(6.dp).clip(CircleShape).background(c.line2)) { Box(Modifier.fillMaxWidth((percent / 100f).coerceIn(0f, 1f)).fillMaxHeight().clip(CircleShape).background(if (high) c.fail else c.accent)) }
        if (note != null) Note(note)
    }
    Panel(spot, null, onClose, 320.dp) {
        model.context?.let { use -> use.percent?.let { p -> Line("上下文", p.toInt(), "${count(use.tokens ?: 0.0)} / ${count(use.window)}", p >= 85) } }
        val card = model.quota?.cards?.firstOrNull { it.active }
        card?.windows?.forEach { w -> Line(w.label, w.percent, w.resetAt?.let { "${resetText(it)} 重置" }, w.exceeded || w.percent >= 90) }
        card?.balance?.let { b -> b.amount?.let { amount -> Row(Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) { Text(b.label.ifBlank { "余额" }, Modifier.weight(1f), style = T.item); Text("%.2f %s".format(amount, b.currency).trim(), style = T.item, fontWeight = FontWeight.SemiBold) } } }
    }
}

internal fun shortPhone(width: Int, height: Int, smallest: Int, tabletop: Boolean) =
    !tabletop && smallest < 600 && height < SHORT && width > height

@Composable
private fun Chat(model: AppModel, scroll: ChatScroll, nav: Nav, wide: Boolean, crease: IntRect?, onBack: (() -> Unit)?, onMenu: (SessionItem, Spot) -> Unit, onDoneReminder: (Boolean) -> Unit, sideButton: @Composable () -> Unit) {
    val focus = LocalFocusManager.current
    val where = listOfNotNull(model.projectName(model.session).ifEmpty { null }, model.connection?.computerName?.takeIf { model.connections.size > 1 }).joinToString(" · ")
    val edge = Modifier.widthIn(max = 800.dp).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
    val asking = model.here.isNotEmpty()
    val screen = LocalConfiguration.current
    val compact = shortPhone(screen.screenWidthDp, screen.screenHeightDp, screen.smallestScreenWidthDp, crease != null)
    val hideExtras = compact || WindowInsets.ime.getBottom(LocalDensity.current) > 0
    // 半折时状态栏压在消息流上，顶栏在屏幕中间，不用再让一次
    val status = WindowInsets.safeDrawing.only(WindowInsetsSides.Top)
    val space = remember { DockSpace() }
    val layer = rememberGraphicsLayer()
    val behind = remember(layer, scroll) { Backdrop(layer) { scroll.list.layoutInfo } }
    CompositionLocalProvider(LocalBackdrop provides behind.takeIf { crease == null }) { ChatFrame(crease, space, bar = {
        Column(if (crease != null) Modifier.consumeWindowInsets(status) else Modifier) {
            val more = remember { Spot() }
            TopBar(model.session?.label ?: "新任务", where, left = { if (onBack != null) BackBtn(onBack) else sideButton() }, right = {
                UsageButton(model)
                Box(Modifier.spot(more)) { RoundBtn(Icons.More, "更多", model.session != null) { focus.clearFocus(); model.session?.let { onMenu(it, more) } } }
            })
            Banner(model, wide || hideExtras) { model.openSession(it); nav.open(Page.Chat) }
        }
    }, messages = {
        MessageList(model, scroll, Modifier.fillMaxSize().then(if (crease == null) Modifier.backdrop(behind) else Modifier), space, if (crease != null) status.asPaddingValues().calculateTopPadding() else 0.dp, onChanges = { nav.push(Page.Changes) }) { nav.push(Page.View(it)) }
    }, dock = {
        Box(Modifier.fillMaxWidth(), Alignment.TopCenter) { Column(edge) {
            if (!hideExtras && model.keepAlive == null && allowReminder(model.link, model.liveIndex) && model.running && !asking) DoneReminderAsk(onDoneReminder)
            if (asking) AskDock(model, model.here)
        } }
    }, foot = {
        Box(if (crease == null) Modifier.fillMaxWidth().footFade(c.bg, bottomBar()) else Modifier.fillMaxWidth(), Alignment.TopCenter) { Column(edge.windowInsetsPadding(bottomBar())) {
            val tall = LocalConfiguration.current.screenHeightDp
            // 半折时只有折痕以下能放：大折叠屏横放剩不到 400，竖着折的小折叠屏够放
            val canFit = if (crease != null) tall / 2 >= 400 else tall >= SHORT
            val showComposer = model.activeQuestion?.answersInComposer != false &&
                (canFit || model.here.none { it.isApproval } || model.answerTarget != null)
            if (showComposer) Composer(model, compact = compact, strip = if (asking || hideExtras) null else ({
                StatusStrip(model) { nav.push(Page.Bench("activity")) }
            }))
            // 审批卡下面自带 8dp，半折时高度紧，不重复留
            else Spacer(Modifier.height(bottomGap() - 8.dp))
        } }
    }) }
}

@Composable
private fun DoneReminderAsk(onChoose: (Boolean) -> Unit) = Row(
    Modifier.padding(horizontal = 10.dp).padding(bottom = 8.dp).fillMaxWidth().lifted(R.pill, c.dark).clip(R.pill).background(c.surface).solid().padding(start = 18.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically
) {
    Text("做完后通知你？", Modifier.weight(1f).padding(vertical = 14.dp), style = T.small)
    TextBtn("不用", style = T.small) { onChoose(false) }
    TextBtn("开启", c.accentText, T.small) { onChoose(true) }
}

internal fun allowReminder(link: Link, liveIndex: Boolean) = link == Link.Open || liveIndex

/** wide 时左栏已经把等你处理的会话排在最前，不再重复提示。onOpen 为空表示就在首页，同样不用提示 */
@Composable
fun Banner(model: AppModel, wide: Boolean = false, onOpen: ((String) -> Unit)? = null) {
    @Composable fun Line(text: String, action: String?, warn: Boolean, onClick: () -> Unit) = Row(Modifier.padding(horizontal = 10.dp, vertical = 4.dp).fillMaxWidth().clip(R.box).background(if (warn) c.failBg else c.askBg).padding(start = 14.dp, end = 4.dp).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f).padding(vertical = 8.dp), if (warn) c.fail else c.askText, style = T.small)
        if (action != null) TextBtn(action, if (warn) c.fail else c.askText, T.small, onClick = onClick)
    }
    // 打开应用和网络抖动时会有一两秒不同步，马上就好的不提示，免得页面跳一下
    val lagging = model.cached || model.link == Link.Reconnecting
    val late by produceState(false, lagging) { value = false; if (lagging) { delay(1_500); value = true } }
    when {
        model.unauthorized -> Line("配对已失效，请在电脑上重新生成二维码", "重新配对", true) { model.pairing = true }
        model.stalled -> Line("连不上电脑，请确认电脑开机、砚在运行", "重试", true) { model.retry() }
        late && model.cached -> Line("还没和电脑同步，先看本机缓存", "刷新", false) { model.retry() }
        late && onOpen != null -> Line("正在重连…", null, false) {}
        model.error.isNotEmpty() -> Line(model.error, "知道了", true) { model.error = "" }
    }
    val away = model.elsewhere
    if (away.isNotEmpty() && !wide && onOpen != null) Line("另一个会话在等你" + if (away.size > 1) "（${away.size}）" else "", "去看看", false) { onOpen(away.first().sessionId!!) }
}

@Composable
private fun SessionMenu(model: AppModel, s: SessionItem, at: Spot, nav: Nav, wide: Boolean, onClose: () -> Unit) {
    var renaming by remember { mutableStateOf(false) }
    var ask by remember { mutableStateOf<Confirm?>(null) }
    val running = model.runners.any { it.sessionId == s.id && (it.busy || (!it.exited && it.waiting)) }
    ask?.let { ConfirmDialog(it, onClose); return }
    if (renaming) { Rename(model, s, onClose); return }
    Panel(at, s.label, onClose) {
        if (s.archivedAt == null) {
            if (s.id == model.sessionId && shown(nav.pages, wide, true).last() == Page.Chat) {
                if (model.history.hasMore || model.history.messages.isNotEmpty()) Row2("会话大纲", icon = Icons.Outline) { onClose(); nav.outline++ }
                Row2("工作台", icon = Icons.Panel) { onClose(); nav.push(Page.Bench("overview")) }
                PanelLine()
            }
            Row2("重命名", icon = Icons.Edit) { renaming = true }
            Row2(if (s.pinned) "取消置顶" else "置顶", icon = Icons.Pin) { onClose(); model.pin(s.id, !s.pinned) }
            Row2("压缩上下文", if (model.compacting != null) "正在压缩…" else if (running) "任务完成后可用" else null, Icons.Compress, enabled = !running && model.compacting == null) { onClose(); model.compact(s.id) }
            PanelLine()
            Row2("归档", if (running) "任务完成后可用" else null, Icons.Archive, enabled = !running) { onClose(); model.archive(s.id, true) }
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
        TextBtn("保存", c.accentText, enabled = !busy && value.text.isNotBlank() && value.text.trim() != s.label) {
            busy = true; error = ""
            scope.launch { try { model.rename(s.id, value.text.trim()); onClose() } catch (cause: CancellationException) { throw cause } catch (cause: Exception) { error = cause.message ?: "没有保存"; busy = false } }
        }
    }, dismissButton = { TextBtn("取消", onClick = onClose) })
}

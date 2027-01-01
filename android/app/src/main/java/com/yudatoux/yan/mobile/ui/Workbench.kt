package com.yudatoux.yan.mobile.ui

import android.annotation.SuppressLint
import android.webkit.WebView
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay

class Loaded<V>(val value: V?, val error: String?)

/** 打开时读一次；every > 0 时停在这一页就隔一阵刷新。刷新失败保留上次的内容 */
@Composable
fun <V> load(vararg keys: Any?, every: Long = 0, read: suspend () -> V): Loaded<V>? {
    var state by remember(*keys) { mutableStateOf<Loaded<V>?>(null) }
    LaunchedEffect(*keys) {
        do {
            try { state = Loaded(read(), null) } catch (error: CancellationException) { throw error } catch (error: Exception) { if (state?.value == null) state = Loaded(null, error.message) }
            if (every > 0) delay(every)
        } while (every > 0)
    }
    return state
}

@Composable
fun <V> Shown(state: Loaded<V>?, content: @Composable (V) -> Unit) = when {
    state == null -> Box(Modifier.fillMaxWidth().padding(32.dp), Alignment.Center) { Spinner() }
    state.value == null -> Text(state.error ?: "读取失败", Modifier.padding(16.dp), c.fail)
    else -> content(state.value)
}

internal fun statusName(s: String) = when (s) {
    "starting" -> "正在启动"; "running" -> "运行中"; "stopping" -> "正在停止"; "done", "completed" -> "已完成"; "error" -> "出错"; "failed" -> "失败"
    "cancelled" -> "已取消"; "stopped" -> "已停止"; "paused" -> "已暂停"; "interrupted" -> "已中断"; "exited" -> "已结束"; else -> s
}

@Composable
private fun Head(text: String) = Text(text, Modifier.padding(start = 14.dp, top = 8.dp), c.fg2, style = T.small, fontWeight = FontWeight.Medium)

internal class BenchState(start: String) {
    var tab by mutableStateOf(start)
    val scroll = ScrollState(0)
    var activity: Work? = null
}

@Composable
internal fun Workbench(model: AppModel, state: BenchState, onBack: () -> Unit, onChanges: () -> Unit, onPatch: (Subagent) -> Unit, onDetail: (String, Subagent) -> Unit) {
    val tab = state.tab
    val client = model.client ?: return
    val sid = model.sessionId
    Column(Modifier.fillMaxSize()) {
        TopBar("工作台", model.session?.label, left = { BackBtn(onBack) })
        Segmented(listOf("overview" to "概览", "activity" to "活动", "branches" to "分支", "quota" to "配额"), tab, Modifier.padding(horizontal = 14.dp, vertical = 6.dp)) { state.tab = it }
        val scroll = state.scroll
        Column(Modifier.weight(1f).topFade(c.bg, { scroll.value.toFloat() }).verticalScroll(scroll).padding(horizontal = 14.dp, vertical = 8.dp).windowInsetsPadding(bottomBar()), Arrangement.spacedBy(10.dp)) {
            if (sid == null && tab != "quota") Note("还没有打开会话") else when (tab) {
                "overview" -> Overview(client, sid!!, onChanges)
                "activity" -> Activity(model, client, sid!!, state, onPatch, onDetail)
                "branches" -> Branches(model, client, sid!!)
                else -> QuotaTab(model, client)
            }
        }
    }
}

@Composable
private fun Overview(client: RemoteClient, sid: String, onChanges: () -> Unit) = Shown(load(client, sid, every = 15_000) { client.insight(sid) }) { data ->
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        data.stats?.let { s ->
            s.context?.percent?.let { p ->
                Card {
                    Row { Text("上下文", Modifier.weight(1f).alignByBaseline()); Text("${p.toInt()}%", Modifier.alignByBaseline(), fontWeight = FontWeight.SemiBold) }
                    LinearProgressIndicator({ (p / 100).toFloat().coerceIn(0f, 1f) }, Modifier.fillMaxWidth().padding(vertical = 10.dp), if (p >= 85) c.fail else c.accent, c.muted, drawStopIndicator = {})
                    Note("${count(s.context.tokens ?: 0.0)} / ${count(s.context.window)} tokens")
                }
            }
            Card { Figures("费用" to "$%.2f".format(s.cost), "Tokens" to count(s.tokens), "工具" to "${s.toolCalls}", "消息" to "${s.messages}") }
        }
        Head("本会话改动")
        val ch = data.changes
        if (ch == null || ch.files.isEmpty()) Card { Note(if (ch?.branch != null) "分支 ${ch.branch}，暂无改动" else "暂无改动") }
        else Card(Modifier.clip(R.box).clickable(role = Role.Button, onClickLabel = "查看改动", onClick = onChanges)) {
            Row(Modifier.padding(bottom = 6.dp), Arrangement.spacedBy(10.dp)) { Note("${ch.branch.orEmpty()} · ${ch.total} 个文件".trimStart(' ', '·'), Modifier.weight(1f).alignByBaseline()); Box(Modifier.alignByBaseline()) { Counts(ch.added, ch.removed) } }
            ch.files.forEach { f -> Row(Modifier.padding(vertical = 6.dp), Arrangement.spacedBy(10.dp)) { Text(f.path, Modifier.weight(1f).alignByBaseline(), style = T.small, maxLines = 1, overflow = TextOverflow.StartEllipsis); Box(Modifier.alignByBaseline()) { Counts(f.added, f.removed) } } }
            if (ch.truncated) Note("文件太多，其余的在电脑上看")
        }
    }
}

/** 名字一排、数值一排，各自按基线对齐：中英文混排时一列一列地叠会高低不齐 */
@Composable
private fun Figures(vararg items: Pair<String, String>) = Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
    Row { items.forEach { Note(it.first, Modifier.weight(1f).alignByBaseline()) } }
    Row { items.forEach { Text(it.second, Modifier.weight(1f).alignByBaseline(), fontWeight = FontWeight.SemiBold, maxLines = 1) } }
}

/** 卡片最下面一行：状态在左，操作在右，三种卡片同一种摆法 */
@Composable
private fun Foot(state: @Composable RowScope.() -> Unit, actions: @Composable RowScope.() -> Unit) = Row(Modifier.fillMaxWidth().padding(top = 6.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
    Row(Modifier.weight(1f), Arrangement.spacedBy(8.dp), Alignment.CenterVertically, state)
    actions()
}

internal class Work(val client: RemoteClient, val sid: String, val agents: List<Subagent>, val jobs: List<Job>, val flows: List<Workflow>)

@Composable
private fun Activity(model: AppModel, client: RemoteClient, sid: String, state: BenchState, onPatch: (Subagent) -> Unit, onDetail: (String, Subagent) -> Unit) {
    var version by remember { mutableIntStateOf(0) }
    var ask by remember { mutableStateOf<Confirm?>(null) }
    fun act(run: suspend (RemoteClient) -> Unit) = model.act({ version++ }, run)
    val loaded = load(client, sid, version, every = 5_000) {
        coroutineScope {
            val a = async { client.subagents(sid).runs }; val j = async { client.jobs(sid).jobs }; val w = async { client.workflows(sid).workflows }
            Work(client, sid, a.await(), j.await(), w.await())
        }
    }
    // 返回时先用同一会话的卡片撑住滚动范围，避免加载占位把位置压回零。
    SideEffect { loaded?.value?.let { state.activity = it } }
    Shown(loaded ?: state.activity?.takeIf { it.client === client && it.sid == sid }?.let { Loaded(it, null) }) { data ->
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (data.agents.isEmpty() && data.jobs.isEmpty() && data.flows.isEmpty()) Note("没有子 Agent、后台命令或工作流", Modifier.padding(16.dp))
            if (data.agents.isNotEmpty()) Head("子 Agent")
            data.agents.forEach { a ->
                Card {
                    val live = a.status == "running" || a.status == "starting"
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClickLabel = "查看详情") { onDetail(sid, a) }, verticalAlignment = Alignment.CenterVertically) {
                        Text(a.title ?: a.task ?: "子 Agent", Modifier.weight(1f), fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Ic(Icons.Right, 16.dp, c.fg3)
                    }
                    (a.error ?: a.latestActivity ?: a.summary)?.let { Text(it, Modifier.padding(top = 4.dp), if (a.error != null) c.fail else c.fg2, style = T.small, maxLines = 4, overflow = TextOverflow.Ellipsis) }
                    val diff = a.diff?.takeIf { it.files > 0 }
                    Foot({
                        if (live) Spinner(13.dp)
                        Note(statusName(a.status), Modifier.alignByBaseline(), if (a.status == "error") c.fail else c.fg3)
                        if (diff != null) { Note("${diff.files} 个文件", Modifier.alignByBaseline()); Box(Modifier.alignByBaseline()) { Counts(diff.additions, diff.deletions) } }
                    }) { if (live) Btn("停止", kind = Kind.Danger) { act { it.stopSubagent(sid, a.id) } } }
                    if (diff != null || (!live && (a.canMerge || a.canDiscard))) FlowRow(Modifier.fillMaxWidth().padding(top = 10.dp), Arrangement.spacedBy(8.dp, Alignment.End), Arrangement.spacedBy(8.dp)) {
                        if (diff != null) Btn("查看改动") { onPatch(a) }
                        if (!live && a.canMerge) {
                            Btn("合并", kind = Kind.Primary) { ask = Confirm("合并改动", "把「${a.title ?: "子 Agent"}」的改动合并到当前工作区？", "合并", danger = false) { act { it.reviewSubagent(sid, a.id, "merge") } } }
                        }
                        if (!live && a.canDiscard) {
                            Btn("放弃", kind = Kind.Danger) { ask = Confirm("放弃改动", "放弃后，「${a.title ?: "子 Agent"}」的改动找不回来。", "放弃改动") { act { it.reviewSubagent(sid, a.id, "discard") } } }
                        }
                    }
                }
            }
            if (data.jobs.isNotEmpty()) Head("后台命令")
            data.jobs.forEach { j -> Card { Text(j.command, style = T.mono, maxLines = 3, overflow = TextOverflow.Ellipsis); Foot({ if (j.live) Spinner(13.dp); Note(statusName(j.state)) }) { if (j.canStop) Btn("停止", kind = Kind.Danger) { act { it.stopJob(sid, j.id) } } } } }
            if (data.flows.isNotEmpty()) Head("工作流")
            data.flows.forEach { w ->
                Card {
                    Text(w.name)
                    Foot({ Note("${statusName(w.status)} · ${w.progress.done}/${w.progress.total}") }) {
                        if (w.canPause) Btn("暂停") { act { it.workflow(sid, w.id, "pause") } }
                        if (w.canResume) Btn("继续") { act { it.workflow(sid, w.id, "resume") } }
                        if (w.canStop) Btn("停止", kind = Kind.Danger) { act { it.workflow(sid, w.id, "stop") } }
                    }
                }
            }
        }
    }
    ask?.let { ConfirmDialog(it) { ask = null } }
}

@Composable
private fun Branches(model: AppModel, client: RemoteClient, sid: String) {
    var version by remember { mutableIntStateOf(0) }
    var ask by remember { mutableStateOf<Confirm?>(null) }
    Shown(load(client, sid, version) { client.branches(sid) }) { data ->
        if (!data.repo) Note("这个会话的目录不是 Git 仓库", Modifier.padding(16.dp)) else Column {
            if (model.running) Note("任务运行时不能切换分支", Modifier.padding(start = 14.dp, bottom = 6.dp))
            data.branches.forEach { b ->
                Row2(b.name, if (b.busy) "正在别的工作树里使用" else null, Icons.Branch, enabled = b.current || (!b.busy && !model.running), trailing = { if (b.current) Ic(Icons.Check, 18.dp, c.accentText) }) {
                    if (!b.current) ask = Confirm("切换分支", "把电脑上的工作区切换到「${b.name}」？", "切换", danger = false) { model.act({ version++ }) { it.switchBranch(sid, b.name) } }
                }
            }
        }
    }
    ask?.let { ConfirmDialog(it) { ask = null } }
}

@Composable
private fun QuotaTab(model: AppModel, client: RemoteClient) {
    Shown(load(client, "usage") { client.usage() }) { u -> Card { Note("最近 7 天"); Spacer(Modifier.height(8.dp)); Figures("费用" to "$%.2f".format(u.cost), "Tokens" to count(u.tokens), "会话" to "${u.sessions}", "消息" to "${u.messages}") } }
    Shown(load(client, "quota") { model.readQuota(client) }) { q ->
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (q.cards.isEmpty()) Note("没有可显示的账号配额", Modifier.padding(16.dp))
            q.cards.forEach { card ->
                Card {
                    Text(card.title, fontWeight = FontWeight.Medium)
                    card.balance?.amount?.let { Note("${card.balance.label} ${"%.2f".format(it)} ${card.balance.currency}", Modifier.padding(top = 4.dp)) }
                    card.windows.forEach { w ->
                        val p = if (w.total > 0) (w.used / w.total).toFloat().coerceIn(0f, 1f) else 0f
                        Row(Modifier.padding(top = 10.dp)) { Note(w.label, Modifier.weight(1f)); Note("已用 ${(p * 100).toInt()}%") }
                        LinearProgressIndicator({ p }, Modifier.fillMaxWidth().padding(top = 6.dp), if (w.exceeded || p >= .9f) c.fail else c.accent, c.muted, drawStopIndicator = {})
                    }
                    card.error?.let { Text(it, Modifier.padding(top = 6.dp), c.fail, style = T.small) }
                }
            }
        }
    }
}

// ---------- 成果预览 ----------

// 和电脑端 src/shared/artifact-security.ts 的响应头同一套规则：按字符串加载不带响应头，拦截器又看不到 WebSocket。
// 必须写在最前面，成果里的脚本才来不及先跑；原文自己的 doctype 会被忽略
private const val ARTIFACT_POLICY = "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'\">"

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun ArtifactScreen(model: AppModel, artifact: Artifact, onBack: () -> Unit) {
    val client = model.client ?: return
    val sid = model.sessionId ?: return
    val state = load(client, sid, artifact.id) { client.artifact(sid, artifact.id) }
    var source by remember { mutableStateOf(false) }
    val live = state?.value?.headers?.get("content-type").orEmpty().let { it.startsWith("text/html") || it.startsWith("image/svg") }
    Column(Modifier.fillMaxSize()) {
        TopBar(artifact.filename, left = { BackBtn(onBack) }, right = { if (live) IconBtn(Icons.Code, if (source) "看预览" else "看代码", tint = if (source) c.accentText else c.fg2) { source = !source } })
        Shown(state) { res ->
            val type = res.headers["content-type"].orEmpty()
            when {
                live && !source -> AndroidView({ context ->
                    WebView(context).apply {
                        // 网页成果是模型写的：能跑脚本，但断网、没有本地文件和存储，也不能跳到别的页面
                        settings.javaScriptEnabled = true
                        settings.blockNetworkLoads = true
                        settings.blockNetworkImage = true
                        settings.allowFileAccess = false
                        settings.allowContentAccess = false
                        settings.domStorageEnabled = false
                        settings.databaseEnabled = false
                        settings.setSupportMultipleWindows(false)
                        // 成果本身也以 data:text/html 的主文档请求经过拦截器，只放行这一次，之后页面自己再跳仍然拦下
                        val opened = java.util.concurrent.atomic.AtomicBoolean()
                        webViewClient = object : android.webkit.WebViewClient() {
                            override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest) = true
                            override fun shouldInterceptRequest(
                                view: WebView,
                                request: android.webkit.WebResourceRequest
                            ): android.webkit.WebResourceResponse? {
                                val url = request.url?.toString().orEmpty()
                                if (request.isForMainFrame && url.startsWith("data:text/html") && opened.compareAndSet(false, true)) return null
                                if (isAllowedArtifactSubresourceUrl(url)) return null
                                return android.webkit.WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), java.io.ByteArrayInputStream(ByteArray(0)))
                            }
                        }
                        loadDataWithBaseURL(null, ARTIFACT_POLICY + res.text, "text/html", "utf-8", null)
                    }
                }, Modifier.fillMaxSize().windowInsetsPadding(bottomBar()), onRelease = { it.destroy() })
                type.startsWith("image/") -> { val image = remember(res) { decodeImage(res.bytes) }; if (image == null) Note("图片打不开", Modifier.padding(20.dp)) else androidx.compose.foundation.Image(image, artifact.filename, Modifier.fillMaxSize().padding(12.dp).windowInsetsPadding(bottomBar())) }
                else -> SelectionContainer(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(18.dp).windowInsetsPadding(bottomBar())) {
                    if (artifact.filename.endsWith(".md", true)) Markdown(res.text.take(200_000)) else Text(res.text.take(200_000), Modifier.horizontalScroll(rememberScrollState()), style = T.mono, softWrap = false)
                }
            }
        }
    }
}

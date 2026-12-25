package com.yudatoux.yan.mobile.ui

import android.annotation.SuppressLint
import android.webkit.WebView
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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

private fun statusName(s: String) = when (s) {
    "starting" -> "正在启动"; "running" -> "运行中"; "stopping" -> "正在停止"; "done", "completed" -> "已完成"; "error" -> "出错"; "failed" -> "失败"
    "cancelled" -> "已取消"; "stopped" -> "已停止"; "paused" -> "已暂停"; "interrupted" -> "已中断"; "exited" -> "已结束"; else -> s
}

@Composable
private fun Head(text: String) = Text(text, Modifier.padding(start = 4.dp, top = 8.dp), c.fg2, style = T.small, fontWeight = FontWeight.Medium)

@Composable
fun Workbench(model: AppModel, start: String, onBack: () -> Unit, onPatch: (Subagent) -> Unit) {
    var tab by remember { mutableStateOf(start) }
    val client = model.client ?: return
    val sid = model.sessionId
    Column(Modifier.fillMaxSize()) {
        TopBar("工作台", model.session?.label, left = { IconBtn(Icons.Back, "返回", onClick = onBack) })
        Segmented(listOf("overview" to "概览", "activity" to "活动", "branches" to "分支", "quota" to "配额"), tab, Modifier.padding(horizontal = 14.dp, vertical = 6.dp)) { tab = it }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 8.dp).windowInsetsPadding(bottomBar()), Arrangement.spacedBy(10.dp)) {
            if (sid == null && tab != "quota") Note("还没有打开会话") else when (tab) {
                "overview" -> Overview(client, sid!!)
                "activity" -> Activity(model, client, sid!!, onPatch)
                "branches" -> Branches(model, client, sid!!)
                else -> QuotaTab(client)
            }
        }
    }
}

@Composable
private fun Overview(client: RemoteClient, sid: String) = Shown(load(client, sid, every = 15_000) { client.insight(sid) }) { data ->
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        data.stats?.let { s ->
            s.context?.percent?.let { p ->
                Card {
                    Row { Text("上下文", Modifier.weight(1f)); Text("${p.toInt()}%", fontWeight = FontWeight.SemiBold) }
                    LinearProgressIndicator({ (p / 100).toFloat().coerceIn(0f, 1f) }, Modifier.fillMaxWidth().padding(vertical = 10.dp), if (p >= 85) c.fail else c.accent, c.muted, drawStopIndicator = {})
                    Note("${count(s.context.tokens ?: 0.0)} / ${count(s.context.window)} tokens")
                }
            }
            Card { Row { Stat("费用", "$%.2f".format(s.cost)); Stat("Tokens", count(s.tokens)); Stat("工具", "${s.toolCalls}"); Stat("消息", "${s.messages}") } }
        }
        Head("本会话改动")
        val ch = data.changes
        if (ch == null || ch.files.isEmpty()) Card { Note(if (ch?.branch != null) "分支 ${ch.branch}，暂无改动" else "暂无改动") }
        else Card {
            Row(Modifier.padding(bottom = 6.dp), Arrangement.spacedBy(10.dp)) { Note("${ch.branch.orEmpty()} · ${ch.total} 个文件".trimStart(' ', '·'), Modifier.weight(1f)); Counts(ch.added, ch.removed) }
            ch.files.forEach { f -> Row(Modifier.padding(vertical = 6.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) { Text(f.path, Modifier.weight(1f), style = T.small, maxLines = 1, overflow = TextOverflow.StartEllipsis); Counts(f.added, f.removed) } }
            if (ch.truncated) Note("文件太多，其余的在电脑上看")
        }
    }
}

@Composable
private fun RowScope.Stat(name: String, value: String) = Column(Modifier.weight(1f)) { Note(name); Text(value, fontWeight = FontWeight.SemiBold, maxLines = 1) }

@Composable
private fun Counts(add: Int, del: Int) = Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { Text("+$add", color = c.add, style = T.small); Text("−$del", color = c.del, style = T.small) }

private class Work(val agents: List<Subagent>, val jobs: List<Job>, val flows: List<Workflow>)

@Composable
private fun Activity(model: AppModel, client: RemoteClient, sid: String, onPatch: (Subagent) -> Unit) {
    var version by remember { mutableIntStateOf(0) }
    var ask by remember { mutableStateOf<Confirm?>(null) }
    fun act(run: suspend (RemoteClient) -> Unit) = model.act({ version++ }, run)
    Shown(load(client, sid, version, every = 5_000) {
        coroutineScope {
            val a = async { client.subagents(sid).runs }; val j = async { client.jobs(sid).jobs }; val w = async { client.workflows(sid).workflows }
            Work(a.await(), j.await(), w.await())
        }
    }) { data ->
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (data.agents.isEmpty() && data.jobs.isEmpty() && data.flows.isEmpty()) Note("没有子 Agent、后台命令或工作流", Modifier.padding(16.dp))
            if (data.agents.isNotEmpty()) Head("子 Agent")
            data.agents.forEach { a ->
                Card {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(a.title ?: a.task.orEmpty(), Modifier.weight(1f), fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        if (a.status == "running" || a.status == "starting") Spinner(13.dp)
                        Note(statusName(a.status), Modifier.padding(start = 8.dp), if (a.status == "error") c.fail else c.fg3)
                    }
                    (a.error ?: a.latestActivity ?: a.summary)?.let { Text(it, Modifier.padding(top = 4.dp), if (a.error != null) c.fail else c.fg2, style = T.small, maxLines = 4, overflow = TextOverflow.Ellipsis) }
                    a.diff?.takeIf { it.files > 0 }?.let { Row(Modifier.padding(top = 6.dp), Arrangement.spacedBy(8.dp)) { Note("${it.files} 个文件"); Counts(it.additions, it.deletions) } }
                    val live = a.status == "running" || a.status == "starting"
                    if (live || (a.diff?.files ?: 0) > 0) FlowRow(Modifier.padding(top = 10.dp), Arrangement.spacedBy(8.dp), Arrangement.spacedBy(8.dp)) {
                        if ((a.diff?.files ?: 0) > 0) Btn("查看改动") { onPatch(a) }
                        if (live) Btn("停止", kind = Kind.Danger) { act { it.stopSubagent(sid, a.id) } }
                        else if (a.review == "pending") {
                            Btn("合并", kind = Kind.Primary) { ask = Confirm("合并改动", "把「${a.title ?: "子 Agent"}」的改动合并到当前工作区？", "合并", danger = false) { act { it.reviewSubagent(sid, a.id, "merge") } } }
                            Btn("放弃", kind = Kind.Danger) { ask = Confirm("放弃改动", "放弃后，「${a.title ?: "子 Agent"}」的改动找不回来。", "放弃改动") { act { it.reviewSubagent(sid, a.id, "discard") } } }
                        }
                    }
                }
            }
            if (data.jobs.isNotEmpty()) Head("后台命令")
            data.jobs.forEach { j -> Card { Text(j.command, style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 19.sp), maxLines = 3, overflow = TextOverflow.Ellipsis); Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) { Note(statusName(j.state), Modifier.weight(1f)); if (j.live) Btn("停止", kind = Kind.Danger) { act { it.stopJob(sid, j.id) } } } } }
            if (data.flows.isNotEmpty()) Head("工作流")
            data.flows.forEach { w ->
                Card {
                    Row { Text(w.name, Modifier.weight(1f)); Note("${statusName(w.status)} · ${w.progress.done}/${w.progress.total}") }
                    if (w.canPause || w.canResume || w.canStop) Row(Modifier.padding(top = 10.dp), Arrangement.spacedBy(8.dp)) {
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
private fun QuotaTab(client: RemoteClient) {
    Shown(load(client, "usage") { client.usage() }) { u -> Card { Note("最近 7 天"); Row(Modifier.padding(top = 8.dp)) { Stat("费用", "$%.2f".format(u.cost)); Stat("Tokens", count(u.tokens)); Stat("会话", "${u.sessions}"); Stat("消息", "${u.messages}") } } }
    Shown(load(client, "quota") { client.quota() }) { q ->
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

// ---------- 子 Agent 改动 ----------

class PatchFile(val path: String) { var added = 0; var removed = 0; val lines = ArrayList<Pair<Char, String>>() }

/** 和网页版 api/patch.ts 同一套规则：进了 @@ 以后「--- 」「+++ 」是正文，不是文件头 */
fun splitPatch(patch: String): List<PatchFile> {
    val files = ArrayList<PatchFile>()
    var inHunk = false
    for (raw in patch.removeSuffix("\n").split('\n')) {
        val line = raw.removeSuffix("\r")
        if (line.startsWith("diff --git ")) { files += PatchFile(Regex(" b/(.+?)\"?$").find(line)?.groupValues?.get(1) ?: line.substring(11)); inHunk = false; continue }
        val f = files.lastOrNull() ?: continue
        when {
            line.startsWith("@@") -> { inHunk = true; f.lines += '@' to line }
            !inHunk -> if (line.startsWith("Binary files ")) f.lines += '@' to "二进制文件"
            line.startsWith("+") -> { f.added++; f.lines += '+' to line }
            line.startsWith("-") -> { f.removed++; f.lines += '-' to line }
            !line.startsWith("\\") -> f.lines += ' ' to line
        }
    }
    return files
}

@Composable
fun PatchScreen(model: AppModel, run: Subagent, onBack: () -> Unit) {
    val client = model.client ?: return
    val sid = model.sessionId ?: return
    val state = load(client, sid, run.id) { client.subagentPatch(sid, run.id).let { splitPatch(it.patch) to it.truncated } }
    val closed = remember { mutableStateMapOf<Int, Boolean>() }
    Column(Modifier.fillMaxSize()) {
        TopBar("改动内容", run.title ?: run.task, left = { IconBtn(Icons.Back, "返回", onClick = onBack) })
        Shown(state) { (files, truncated) ->
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 32.dp)) {
                if (files.isEmpty()) item { Note("没有改动", Modifier.padding(20.dp)) }
                files.forEachIndexed { i, f ->
                    item(key = "f$i") {
                        Row2(f.path, trailing = { Counts(f.added, f.removed); Spacer(Modifier.width(8.dp)); Ic(if (closed[i] == true) Icons.Right else Icons.Down, 14.dp, c.fg3) }) { closed[i] = closed[i] != true }
                    }
                    if (closed[i] != true) items(f.lines.size, key = { "$i:$it" }) { n ->
                        val (kind, text) = f.lines[n]
                        Text(text, Modifier.fillMaxWidth().background(when (kind) { '+' -> c.add.copy(alpha = .12f); '-' -> c.del.copy(alpha = .12f); '@' -> c.muted; else -> Color.Transparent }).padding(horizontal = 14.dp, vertical = 1.dp), if (kind == '@') c.fg3 else c.fg, style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 18.sp))
                    }
                }
                if (truncated) item { Note("改动太长，只显示了前面一部分", Modifier.padding(20.dp)) }
            }
        }
    }
}

// ---------- 成果预览 ----------

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun ArtifactScreen(model: AppModel, artifact: Artifact, onBack: () -> Unit) {
    val client = model.client ?: return
    val sid = model.sessionId ?: return
    Column(Modifier.fillMaxSize()) {
        TopBar(artifact.filename, left = { IconBtn(Icons.Back, "返回", onClick = onBack) })
        Shown(load(client, sid, artifact.id) { client.artifact(sid, artifact.id) }) { res ->
            val type = res.headers["content-type"].orEmpty()
            when {
                type.startsWith("text/html") || type.startsWith("image/svg") -> AndroidView({ context ->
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
                        webViewClient = object : android.webkit.WebViewClient() {
                            override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest) = true
                            override fun shouldInterceptRequest(
                                view: WebView,
                                request: android.webkit.WebResourceRequest
                            ): android.webkit.WebResourceResponse? {
                                val url = request.url?.toString().orEmpty()
                                if (isAllowedArtifactSubresourceUrl(url)) return null
                                return android.webkit.WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), java.io.ByteArrayInputStream(ByteArray(0)))
                            }
                        }
                        loadDataWithBaseURL(null, res.text, "text/html", "utf-8", null)
                    }
                }, Modifier.fillMaxSize().windowInsetsPadding(bottomBar()), onRelease = { it.destroy() })
                type.startsWith("image/") -> { val image = remember(res) { decodeImage(res.bytes) }; if (image == null) Note("图片打不开", Modifier.padding(20.dp)) else androidx.compose.foundation.Image(image, artifact.filename, Modifier.fillMaxSize().padding(12.dp).windowInsetsPadding(bottomBar())) }
                else -> SelectionContainer(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(18.dp).windowInsetsPadding(bottomBar())) {
                    if (artifact.filename.endsWith(".md", true)) Markdown(res.text.take(200_000)) else Text(res.text.take(200_000), Modifier.horizontalScroll(rememberScrollState()), style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 20.sp), softWrap = false)
                }
            }
        }
    }
}

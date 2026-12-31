package com.yudatoux.yan.mobile.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.DiffFile
import com.yudatoux.yan.mobile.core.SessionDiff
import com.yudatoux.yan.mobile.core.Subagent
import com.yudatoux.yan.mobile.core.ToolCall
import com.yudatoux.yan.mobile.core.str
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/** kind 是 +、-、空格或 @（段落分隔）；no 是行号，删掉的行用旧行号，其余用新行号 */
data class PatchLine(val kind: Char, val text: String, val no: Int? = null)
class PatchFile(val path: String, val status: String = "") { var added = 0; var removed = 0; var omitted: String? = null; val lines = ArrayList<PatchLine>() }

private val HUNK = Regex("^@@ -(\\d+)(?:,\\d+)? \\+(\\d+)(?:,\\d+)? @@ ?(.*)$")

/** 和网页版 api/patch.ts 同一套规则：进了 @@ 以后「--- 」「+++ 」是正文，不是文件头 */
fun splitPatch(patch: String): List<PatchFile> {
    val files = ArrayList<PatchFile>()
    var inHunk = false
    var old = 0
    var now = 0
    for (raw in patch.removeSuffix("\n").split('\n')) {
        val line = raw.removeSuffix("\r")
        if (line.startsWith("diff --git ")) { files += PatchFile(Regex(" b/(.+?)\"?$").find(line)?.groupValues?.get(1) ?: line.substring(11)); inHunk = false; continue }
        val f = files.lastOrNull() ?: continue
        when {
            line.startsWith("@@") -> {
                inHunk = true
                val at = HUNK.find(line)
                old = at?.groupValues?.get(1)?.toIntOrNull() ?: 0; now = at?.groupValues?.get(2)?.toIntOrNull() ?: 0
                val near = at?.groupValues?.get(3).orEmpty()
                if (near.isNotEmpty() || f.lines.isNotEmpty()) f.lines += PatchLine('@', near)
            }
            !inHunk -> if (line.startsWith("Binary files ")) f.omitted = "binary"
            line.startsWith("+") -> { f.added++; f.lines += PatchLine('+', line.drop(1), now++) }
            line.startsWith("-") -> { f.removed++; f.lines += PatchLine('-', line.drop(1), old++) }
            !line.startsWith("\\") -> { f.lines += PatchLine(' ', line.drop(1), now++); old++ }
        }
    }
    return files
}

private fun fileOf(d: DiffFile) = PatchFile(d.path, d.status).apply {
    d.patch?.let { patch -> splitPatch(patch).forEach { lines += it.lines; if (it.omitted != null) omitted = it.omitted } }
    added = d.added; removed = d.removed; d.omitted?.let { omitted = it }
}

/** 编辑类工具改了什么：电脑发来的参数里有改前改后的文字，没有行号 */
fun editLines(call: ToolCall): List<PatchLine> {
    val args = call.args as? JsonObject ?: return emptyList()
    fun JsonObject.first(vararg keys: String) = keys.firstNotNullOfOrNull { str(it) }
    val edits = (args["edits"] as? JsonArray)?.mapNotNull { it as? JsonObject } ?: listOf(args)
    return edits.flatMapIndexed { i, e ->
        val before = e.first("oldText", "old_string", "TargetContent")
        val after = e.first("newText", "new_string", "ReplacementContent", "content")
        if (before == null && after == null) return@flatMapIndexed emptyList()
        (if (i > 0) listOf(PatchLine('@', "")) else emptyList()) + before.orEmpty().rows().map { PatchLine('-', it) } + after.orEmpty().rows().map { PatchLine('+', it) }
    }
}
private fun String.rows() = if (isEmpty()) emptyList() else removeSuffix("\n").split('\n').map { it.removeSuffix("\r") }

/** 二进制文件、只改名的文件没有行数，什么都不写 */
@Composable
fun Counts(add: Int, del: Int) = Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
    if (add > 0) Text("+$add", color = c.add, style = T.small, maxLines = 1)
    if (del > 0) Text("−$del", color = c.del, style = T.small, maxLines = 1)
}

@Composable
fun DiffLine(line: PatchLine, gutter: Boolean = true) {
    if (line.kind == '@') return Text(line.text.ifEmpty { "⋯" }, Modifier.fillMaxWidth().background(c.muted.copy(alpha = .6f)).padding(horizontal = 12.dp, vertical = 3.dp), c.fg3, style = T.code, maxLines = 1, overflow = TextOverflow.Ellipsis)
    val tint = when (line.kind) { '+' -> c.add; '-' -> c.del; else -> Color.Transparent }
    val back = if (line.kind == ' ') Color.Transparent else tint.copy(alpha = if (c.dark) .16f else .1f)
    // 行高只由代码决定，行号和正负号按首行基线贴过去：每一行都等高，底色才连得上
    Layout({
        Text(if (gutter) line.no?.toString().orEmpty() else "", Modifier.clearAndSetSemantics {}, if (line.kind == ' ') c.fg3 else tint, style = T.code, maxLines = 1, softWrap = false)
        Text(if (line.kind == ' ') "" else if (line.kind == '-') "−" else "+", color = tint, style = T.code)
        Text(line.text, style = T.code)
    }, Modifier.fillMaxWidth().background(back)) { (no, sign, code), box ->
        val from = if (gutter) 35.sp.roundToPx() else 0
        val start = from + if (gutter) 22.dp.roundToPx() else 24.dp.roundToPx()
        val main = code.measure(Constraints(maxWidth = (box.maxWidth - start - 10.dp.roundToPx()).coerceAtLeast(0)))
        val side = listOf(no, sign).map { it.measure(Constraints()) }
        layout(box.maxWidth, main.height) {
            main.place(start, 0)
            side[0].place(from - side[0].width, main[FirstBaseline] - side[0][FirstBaseline])
            side[1].place((from + start - side[1].width) / 2, main[FirstBaseline] - side[1][FirstBaseline])
        }
    }
}

private fun statusOf(f: PatchFile) = when (f.status) { "A", "?" -> "新增"; "D" -> "删除"; "R" -> "改名"; "U" -> "冲突"; else -> null }

/** 改动特别长的文件先收着，免得把后面的文件顶到看不见 */
private const val LONG_FILE = 600
private val HEAD = Squircle(26.dp, bottom = false)
private val FOOT = Squircle(26.dp, top = false)

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DiffList(files: List<PatchFile>, truncated: Boolean, start: Dp = 8.dp) {
    // 边看边刷新时文件还是那几个，收起的别又展开
    val closed = remember(files.map { it.path }) { mutableStateMapOf<Int, Boolean>().apply { files.forEachIndexed { i, f -> if (f.lines.size > LONG_FILE) put(i, true) } } }
    val bottom = bottomBar().asPaddingValues().calculateBottomPadding()
    val list = rememberLazyListState()
    LazyColumn(Modifier.fillMaxSize().topFade(c.bg, list::scrolled), list, contentPadding = PaddingValues(bottom = bottom + 28.dp)) {
        if (files.isEmpty()) item { Note("没有改动", Modifier.padding(20.dp)) }
        files.forEachIndexed { i, f ->
            val shut = closed[i] == true
            stickyHeader(key = "f$i", contentType = "file") { FileHead(f, shut, start) { closed[i] = !shut } }
            if (shut) return@forEachIndexed
            if (f.lines.isEmpty()) item(key = "n$i") { Box(Modifier.padding(start = start, end = 8.dp).fillMaxWidth().clip(FOOT).background(c.surface)) { Note(when (f.omitted) { "binary" -> "二进制文件"; "large" -> "内容太长，请在电脑上看"; "sensitive" -> "可能含密钥，请在电脑上看"; null, "" -> "没有文字改动"; else -> "请在电脑上看" }, Modifier.padding(start = 16.dp, bottom = 14.dp)) } }
            else items(f.lines.size, key = { "$i:$it" }, contentType = { "line" }) { n -> Box(Modifier.padding(start = start, end = 8.dp).then(if (n == f.lines.lastIndex) Modifier.clip(FOOT).background(c.surface).padding(bottom = 14.dp) else Modifier.background(c.surface))) { DiffLine(f.lines[n]) } }
        }
        if (truncated) item { Note("改动太多，其余的在电脑上看", Modifier.padding(20.dp)) }
    }
}

@Composable
private fun FileHead(f: PatchFile, shut: Boolean, start: Dp, onToggle: () -> Unit) = Box(Modifier.fillMaxWidth().background(c.bg).padding(start = start, end = 8.dp, top = 8.dp)) {
    val dir = f.path.substringBeforeLast('/', "")
    Row(
        Modifier.fillMaxWidth().clip(if (shut) R.xl else HEAD).background(c.surface).clickable(role = Role.Button, onClick = onToggle).semantics { stateDescription = if (shut) "已收起" else "已展开" }.heightIn(min = 62.dp).padding(horizontal = 16.dp, vertical = 10.dp),
        Arrangement.spacedBy(10.dp), Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(f.path.substringAfterLast('/'), Modifier.weight(1f, false), style = T.item, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                statusOf(f)?.let { Text(it, color = c.fg3, style = T.tiny) }
            }
            if (dir.isNotEmpty()) Text(dir, color = c.fg3, style = T.small, maxLines = 1, overflow = TextOverflow.StartEllipsis)
        }
        if (f.added + f.removed > 0) Counts(f.added, f.removed)
        Ic(if (shut) Icons.Right else Icons.Down, 14.dp, c.fg3)
    }
}

/** 会话工作目录里还没提交的改动 */
@Composable
fun ChangesScreen(model: AppModel, side: Boolean = false, onBack: () -> Unit) {
    val client = model.client ?: return
    val sid = model.sessionId ?: return
    var state by remember(client, sid) { mutableStateOf<Loaded<Pair<SessionDiff, List<PatchFile>>>?>(null) }
    // 并排开着时会话还在往下做，每轮结束改动数一变就重读，读的时候旧内容留着
    LaunchedEffect(client, sid, model.changes) {
        try { state = Loaded(client.diff(sid).let { d -> d to d.files.map(::fileOf) }, null) }
        catch (error: CancellationException) { throw error }
        catch (error: Exception) { if (state?.value == null) state = Loaded(null, error.message) }
    }
    Column(Modifier.fillMaxSize()) {
        val d = state?.value?.first
        TopBar(if (d == null) "改动" else "${d.total} 个文件", d?.branch, left = { if (side) RoundBtn(Icons.Close, "关闭改动", onClick = onBack) else BackBtn(onBack) }, right = { if (d != null) Box(Modifier.padding(end = 8.dp)) { Counts(d.added, d.removed) } })
        Shown(state) { (diff, files) -> DiffList(files, diff.truncated, if (side) 0.dp else 8.dp) }
    }
}

/** 子 Agent 在自己的工作树里做的改动 */
@Composable
fun PatchScreen(model: AppModel, run: Subagent, onBack: () -> Unit) {
    val client = model.client ?: return
    val sid = model.sessionId ?: return
    val state = load(client, sid, run.id) { client.subagentPatch(sid, run.id).let { splitPatch(it.patch) to it.truncated } }
    Column(Modifier.fillMaxSize()) {
        TopBar(run.title ?: run.task.orEmpty(), run.diff?.let { "${it.files} 个文件" }, left = { BackBtn(onBack) }, right = { run.diff?.let { Box(Modifier.padding(end = 8.dp)) { Counts(it.additions, it.deletions) } } })
        Shown(state) { (files, truncated) -> DiffList(files, truncated) }
    }
}

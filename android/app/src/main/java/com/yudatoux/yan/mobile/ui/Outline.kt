package com.yudatoux.yan.mobile.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.HistoryPage
import com.yudatoux.yan.mobile.core.RemoteException
import kotlinx.coroutines.launch

internal data class OutlineEntry(val id: String, val title: String)

internal fun HistoryPage.outlineEntries(): List<OutlineEntry> = messages.mapNotNull { m ->
    if (m.role != "user" || m.isHostNotice()) return@mapNotNull null
    val title = m.text.orEmpty().trim().take(160).replace('\n', ' ').replace('\r', ' ')
    OutlineEntry(m.id, title.ifBlank { if (m.images.isNullOrEmpty()) "提问" else "图片" })
}

internal suspend fun collectOutline(latest: HistoryPage, earlier: suspend (String) -> HistoryPage): List<OutlineEntry> {
    val pages = ArrayDeque<List<OutlineEntry>>()
    val visited = HashSet<String>()
    var page = latest
    while (true) {
        pages.addFirst(page.outlineEntries())
        if (!page.hasMore) break
        val before = page.nextBefore?.takeIf { it.isNotBlank() && visited.add(it) }
            ?: throw RemoteException(409, "历史已变化，请重新打开大纲")
        page = earlier(before)
    }
    return pages.flatten().distinctBy { it.id }
}

@Composable
internal fun OutlineSheet(model: AppModel, current: String?, onClose: () -> Unit, onLocate: (String) -> Unit) {
    val client = model.client ?: return
    val sid = model.sessionId ?: return
    val scope = rememberCoroutineScope()
    var retry by remember { mutableIntStateOf(0) }
    var entries by remember { mutableStateOf<List<OutlineEntry>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var locating by remember { mutableStateOf<String?>(null) }
    // 打开时固定这一版，避免生成中的回复或补页重排正在点选的目录。
    LaunchedEffect(client, sid, retry) {
        error = null
        entries = null
        val latest = model.history
        entries = try {
            collectOutline(latest) { before -> client.history(sid, 500, before, outlineOnly = true) }
        } catch (e: RemoteException) {
            error = e.message ?: "没能读取更早的提问"
            latest.outlineEntries()
        }
    }
    Sheet("会话大纲", onClose, scroll = false) {
        val turns = entries
        error?.let { message ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                Note(message, Modifier.weight(1f), c.fail)
                TextBtn("重试") { retry++ }
            }
        }
        when {
            turns == null -> Box(Modifier.fillMaxWidth().height(100.dp), Alignment.Center) { Spinner() }
            turns.isEmpty() -> Note("还没有提问", Modifier.padding(16.dp))
            else -> LazyColumn(Modifier.fillMaxWidth().weight(1f, false)) {
                itemsIndexed(turns, key = { _, entry -> entry.id }) { index, entry ->
                    val here = entry.id == current
                    Row2("${index + 1}.  ${entry.title}", selected = here, enabled = locating == null && !model.loadingMore, trailing = {
                        if (locating == entry.id) Spinner() else if (here) Text("当前", color = c.accentText, style = T.small)
                    }) {
                        locating = entry.id
                        scope.launch {
                            if (model.loadEarlier(entry.id)) onLocate(entry.id)
                            else error = "没能定位到这条提问，请刷新大纲"
                            locating = null
                        }
                    }
                }
            }
        }
    }
}

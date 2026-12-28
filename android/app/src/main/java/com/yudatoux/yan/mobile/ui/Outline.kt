package com.yudatoux.yan.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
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

internal fun List<OutlineEntry>.outlineStart(current: String?): Int =
    (indexOfFirst { it.id == current } - 1).coerceAtLeast(0)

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
            else -> {
                val list = rememberLazyListState(initialFirstVisibleItemIndex = turns.outlineStart(current))
                LazyColumn(Modifier.fillMaxWidth().weight(1f, false).navigationBarsPadding().topFade(c.surface, list::scrolled), list) {
                    itemsIndexed(turns, key = { _, entry -> entry.id }) { index, entry ->
                        val here = entry.id == current
                        Row(Modifier.fillMaxWidth().clip(R.ctl)
                            .then(if (here) Modifier.background(c.muted) else Modifier)
                            .semantics { selected = here }
                            .clickable(enabled = locating == null && !model.loadingMore, role = Role.Button) {
                                locating = entry.id
                                scope.launch {
                                    if (model.loadEarlier(entry.id)) onLocate(entry.id)
                                    else error = "没能定位到这条提问，请刷新大纲"
                                    locating = null
                                }
                            }.heightIn(min = 52.dp).padding(horizontal = 14.dp, vertical = 8.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text((index + 1).toString(), Modifier.widthIn(min = 24.dp), color = if (here) c.accentText else c.fg3, style = T.small)
                            Text(entry.title, Modifier.weight(1f), style = T.item, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            if (locating == entry.id) Spinner() else if (here) Text("当前", color = c.accentText, style = T.small)
                        }
                    }
                }
            }
        }
    }
}

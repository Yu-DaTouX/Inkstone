package com.yudatoux.yan.mobile.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.Todo

/** 输入框这张卡的最上面一行：待办做到第几步（点开看清单）、几个子 Agent、几条后台命令。什么都没有就不占位 */
@Composable
fun StatusStrip(model: AppModel, onWork: () -> Unit) {
    val todos = model.todos
    val done = todos.count { it.state == "done" }
    // 全做完、也不在跑了，清单就没有再看的必要
    val plan = todos.isNotEmpty() && (done < todos.size || model.running)
    val (agents, jobs) = model.helpers
    if (!plan && agents == 0 && jobs == 0) return
    var open by remember(model.sessionId) { mutableStateOf(false) }
    Column(Modifier.padding(start = 6.dp, top = 6.dp, end = 6.dp).fillMaxWidth().clip(R.box).background(c.muted.copy(alpha = if (c.dark) .8f else 1f))) {
        Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { if (plan) open = !open else onWork() }.semantics { if (plan) stateDescription = if (open) "已展开" else "已收起" }.height(42.dp).padding(start = 12.dp, end = 12.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
            if (plan) {
                val now = todos.firstOrNull { it.state == "running" } ?: todos.firstOrNull { it.state != "done" }
                Ring(done.toFloat() / todos.size)
                Text("$done/${todos.size}", Modifier.semantics { contentDescription = "待办 $done/${todos.size}" }, c.fg, style = T.small, fontWeight = FontWeight.SemiBold)
                Text(now?.text.orEmpty(), Modifier.weight(1f), c.fg2, style = T.small, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (agents > 0) Count(Icons.Bot, agents, "$agents 个子 Agent 在跑", !plan, onWork)
            if (jobs > 0) Count(Icons.Tool, jobs, "$jobs 条后台命令", !plan, onWork)
            if (plan) Ic(if (open) Icons.Down else Icons.Up, 14.dp, c.fg3) else { Spacer(Modifier.weight(1f)); Ic(Icons.Right, 14.dp, c.fg3) }
        }
        if (plan && open) Column(Modifier.fillMaxWidth().heightIn(max = 220.dp).verticalScroll(rememberScrollState()).padding(start = 12.dp, end = 12.dp, bottom = 8.dp)) { todos.forEach { Step(it) } }
    }
}

/** 没有待办时地方够，把话说全；有待办时只写数字 */
@Composable
private fun Count(icon: ImageVector, n: Int, said: String, full: Boolean, onClick: () -> Unit) = Row(
    Modifier.clip(R.ctl).clickable(role = Role.Button, onClick = onClick).fillMaxHeight().padding(horizontal = 4.dp).semantics { contentDescription = said }, Arrangement.spacedBy(6.dp), Alignment.CenterVertically
) { Ic(icon, 16.dp, c.fg2); Text(if (full) said else "$n", color = c.fg2, style = T.small) }

@Composable
private fun Ring(part: Float) {
    val track = c.line2
    val fill = c.accent
    Canvas(Modifier.size(15.dp)) {
        val w = 2.5.dp.toPx()
        drawCircle(track, (size.minDimension - w) / 2, style = Stroke(w))
        if (part > 0) drawArc(fill, -90f, 360 * part, false, androidx.compose.ui.geometry.Offset(w / 2, w / 2), androidx.compose.ui.geometry.Size(size.width - w, size.height - w), style = Stroke(w, cap = StrokeCap.Round))
    }
}

@Composable
private fun Step(todo: Todo) = Row(Modifier.padding(vertical = 7.dp), Arrangement.spacedBy(12.dp)) {
    Box(Modifier.size(16.dp, with(LocalDensity.current) { T.small.lineHeight.toDp() }), Alignment.Center) {
        when (todo.state) {
            "done" -> Ic(Icons.Check, 15.dp, c.ok, "已完成")
            "running" -> Ic(Icons.Right, 15.dp, c.accentText, "进行中")
            "blocked" -> Ic(Icons.Alert, 15.dp, c.fail, "受阻")
            else -> Box(Modifier.size(12.dp).border(1.5.dp, c.fg3, CircleShape))
        }
    }
    Text(todo.text, color = if (todo.state == "done") c.fg3 else c.fg, style = T.small, fontWeight = if (todo.state == "running") FontWeight.Medium else null)
}

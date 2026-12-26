package com.yudatoux.yan.mobile.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.Todo

/** 输入框上方一行：待办做到第几步（点开看清单）、几个子 Agent、几条后台命令。什么都没有就不占位 */
@Composable
fun StatusStrip(model: AppModel, onWork: () -> Unit) {
    val todos = model.todos
    val done = todos.count { it.state == "done" }
    // 全做完、也不在跑了，清单就没有再看的必要
    val plan = todos.isNotEmpty() && (done < todos.size || model.running)
    val (agents, jobs) = model.helpers
    if (!plan && agents == 0 && jobs == 0) return
    var open by remember(model.sessionId) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(bottom = 8.dp)) {
        AnimatedVisibility(plan && open, enter = expandVertically(Motion.mid(), Alignment.Bottom) + fadeIn(Motion.mid()), exit = shrinkVertically(Motion.mid(), Alignment.Bottom) + fadeOut(Motion.mid())) {
            Column(Modifier.padding(bottom = 8.dp).fillMaxWidth().clip(R.pill).background(c.surface).solid().border(1.dp, c.line2, R.pill).heightIn(max = 260.dp).verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 12.dp)) { todos.forEach { Step(it) } }
        }
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            if (plan) {
                val now = todos.firstOrNull { it.state == "running" } ?: todos.firstOrNull { it.state != "done" }
                Pill(Modifier.weight(1f, false).semantics { contentDescription = "待办 $done/${todos.size}" }, { open = !open }) {
                    Ring(done.toFloat() / todos.size)
                    Text("$done/${todos.size}", color = c.fg, style = T.small)
                    if (now != null) Text(now.text, Modifier.weight(1f, false), c.fg2, style = T.small, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (agents > 0) CountPill(Icons.Bot, agents, "$agents 个子 Agent 在跑", onWork)
            if (jobs > 0) CountPill(Icons.Tool, jobs, "$jobs 条后台命令", onWork)
        }
    }
}

@Composable
private fun Pill(modifier: Modifier, onClick: () -> Unit, content: @Composable RowScope.() -> Unit) = Row(
    modifier.height(40.dp).clip(R.pill).background(c.surface).border(1.dp, c.line, R.pill).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 13.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically, content
)

@Composable
private fun CountPill(icon: ImageVector, n: Int, said: String, onClick: () -> Unit) = Pill(Modifier.semantics { contentDescription = said }, onClick) { Ic(icon, 16.dp, c.fg2); Text("$n", color = c.fg, style = T.small) }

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
            "running" -> Spinner(13.dp)
            "blocked" -> Ic(Icons.Alert, 15.dp, c.fail, "受阻")
            else -> Box(Modifier.size(12.dp).border(1.5.dp, c.fg3, CircleShape))
        }
    }
    Text(todo.text, color = if (todo.state == "done") c.fg3 else c.fg, style = T.small)
}

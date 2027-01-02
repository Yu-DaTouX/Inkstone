package com.yudatoux.yan.mobile.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.core.ReplyPair

val inks = listOf("green" to "绿", "amber" to "黄", "blue" to "蓝", "purple" to "紫", "pink" to "粉")

@Composable
fun inkColor(name: String): Color = when (name) {
    "amber" -> Color(0xFFEAA600); "blue" -> Color(0xFF249FF3); "purple" -> Color(0xFFAC79F4); "pink" -> Color(0xFFF167A4); else -> c.ok
}

/** sweep 放在列表外层：划过一次后滚走再滚回来不重划 */
class Ink(val quote: String, val color: Color, val sweep: Animatable<Float, AnimationVector1D>)

/** 引文每行一笔的范围，上下按基线量，和行内代码的底块一样高 */
fun strokes(laid: TextLayoutResult, range: IntRange, size: Float): List<Rect> =
    (laid.getLineForOffset(range.first)..laid.getLineForOffset(range.last)).mapNotNull { line ->
        val from = maxOf(range.first, laid.getLineStart(line))
        val to = minOf(range.last + 1, laid.getLineEnd(line, visibleEnd = true))
        if (from >= to) null else Rect(laid.getBoundingBox(from).left, laid.getLineBaseline(line) - size * 1.02f, laid.getBoundingBox(to - 1).right, laid.getLineBaseline(line) + size * .36f)
    }

/** 最宽的一行划 400ms，其余行同速，整句不超过 800ms */
fun sweepMillis(lines: List<Rect>): Int {
    val widest = lines.maxOfOrNull { it.width } ?: return 400
    return (400 * (lines.sumOf { it.width.toDouble() } / widest).coerceAtMost(2.0)).toInt()
}

/** 折行的句子接成一笔：上一行划到头，下一行才起笔 */
fun DrawScope.markers(lines: List<Rect>, color: Color, sweep: Float) {
    var left = sweep * lines.sumOf { it.width.toDouble() }.toFloat()
    lines.forEachIndexed { i, line ->
        if (sweep >= 1f || left > 0f) marker(line, i % 2 == 1, color, if (sweep >= 1f) 1f else (left / line.width).coerceAtMost(1f))
        left -= line.width
    }
}

/** 边缘略斜，像手画的 */
private fun DrawScope.marker(box: Rect, odd: Boolean, color: Color, sweep: Float) {
    val over = 3.dp.toPx()
    val w = box.width + over * 2
    fun at(x: Float, y: Float) = Offset(box.left - over + w * x / 100, box.top + box.height * y / 20)
    val path = Path().apply {
        fun line(x: Float, y: Float) = at(x, y).let { lineTo(it.x, it.y) }
        fun bend(x: Float, y: Float, tx: Float, ty: Float) { val p = at(x, y); val t = at(tx, ty); quadraticTo(p.x, p.y, t.x, t.y) }
        at(1f, 2f).let { moveTo(it.x, it.y) }
        bend(42f, if (odd) 4f else 0f, 100f, 1f); line(99f, 18f); bend(51f, 20f, 0f, 19f); close()
    }
    clipRect(box.left - over, box.top, box.left - over + w * sweep, box.bottom) { drawPath(path, color.copy(alpha = .26f)) }
}

/** 二选一回复：点一下发出去，长按先填进输入框改。一行放得下就并排分满，放不下各占一行 */
@Composable
fun SuggestedReplies(pair: ReplyPair, ink: Color, enabled: Boolean, onSend: (String) -> Unit, onEdit: (String) -> Unit) = Layout({
    pair.choices.forEachIndexed { i, text ->
        val target = pair.target == i
        val face = c.on(Plane.Lift).surface
        val back = if (target) ink.copy(alpha = .09f).compositeOver(face) else face
        Box(
            Modifier.lifted(R.xl, c.dark).clip(R.xl).background(back).then(if (target) Modifier.border(1.5.dp, ink, R.xl) else Modifier)
                .combinedClickable(enabled = enabled, role = Role.Button, onLongClickLabel = "填入输入框", onLongClick = { onEdit(text) }) { onSend(text) }
                .heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 8.dp), Alignment.Center
        ) { Text(text, color = if (enabled) c.fg else c.fg.copy(alpha = .5f), style = T.item, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis) }
    }
}) { items, box ->
    val gap = 8.dp.roundToPx()
    val wants = items.map { it.maxIntrinsicWidth(Constraints.Infinity) }
    val beside = wants.sum() + gap <= box.maxWidth
    val spare = box.maxWidth - gap - wants.sum()
    val widths = if (beside) listOf(wants[0] + spare / 2, wants[1] + spare - spare / 2) else wants.map { box.maxWidth }
    val tall = items.mapIndexed { i, it -> it.minIntrinsicHeight(widths[i]) }
    val placed = items.mapIndexed { i, it -> it.measure(Constraints.fixed(widths[i], if (beside) tall.max() else tall[i])) }
    layout(box.maxWidth, if (beside) placed.maxOf { it.height } else placed.sumOf { it.height } + gap) {
        placed[0].place(0, 0)
        if (beside) placed[1].place(widths[0] + gap, 0) else placed[1].place(0, placed[0].height + gap)
    }
}

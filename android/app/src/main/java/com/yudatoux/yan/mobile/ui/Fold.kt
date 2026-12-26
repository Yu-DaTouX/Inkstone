package com.yudatoux.yan.mobile.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.dp
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowLayoutInfo

/** 横着折起一半、像笔记本那样立着时折痕的位置；别的姿态都是 null，书本姿态照常走双栏 */
fun tabletopCrease(info: WindowLayoutInfo): IntRect? = info.displayFeatures.filterIsInstance<FoldingFeature>()
    .firstOrNull { it.state == FoldingFeature.State.HALF_OPENED && it.orientation == FoldingFeature.Orientation.HORIZONTAL }
    ?.bounds?.let { IntRect(it.left, it.top, it.right, it.bottom) }

/**
 * 半折时消息流占到哪一行为止：55%，但不能停在铰链中间。
 * 分屏后折痕可能贴着窗口边甚至在窗口外，这时上下分开没有意义，返回 null
 */
fun tabletopSplit(height: Int, creaseTop: Int, creaseBottom: Int): Int? =
    if (height <= 0 || creaseTop < height / 4 || creaseBottom > height * 3 / 4) null else maxOf((height * .55f).toInt(), creaseBottom)

/**
 * 会话页的上下排布。平时消息铺到屏幕底，提问卡和输入框浮在它上面，space 告诉消息流末尾让开多少；半折时消息在最上面盖过折痕，其余都到下半屏。
 * 两种摆法是同一棵树，只换测量和摆放：展开合上时草稿、焦点、键盘和打开的弹层都不会丢
 */
@Composable
fun ChatFrame(crease: IntRect?, space: DockSpace, bar: @Composable () -> Unit, messages: @Composable () -> Unit, dock: @Composable () -> Unit, foot: @Composable () -> Unit) =
    Layout(listOf(bar, messages, dock, foot)) { (bars, lists, docks, feet), box ->
        val h = box.maxHeight
        val split = crease?.let { tabletopSplit(h, it.top, it.bottom) }
        fun List<Measurable>.fit(max: Int) = map { it.measure(Constraints(minWidth = box.maxWidth, maxWidth = box.maxWidth, maxHeight = max.coerceAtLeast(0))) }
        val top = bars.fit(h)
        val barH = top.sumOf { it.height }
        val end = feet.fit(h - barH)
        val rest = h - barH - end.sumOf { it.height }
        // 键盘弹出后下半屏放不下，卡片至少留出能滚动的高度，由消息流让出来
        // 卡片较高时可以借用分界和折痕之间那一段，但不越过折痕
        val card = docks.fit(if (split == null) rest else maxOf(rest - crease.bottom, minOf(rest / 2, 160.dp.roundToPx())))
        val lower = card.sumOf { it.height } + end.sumOf { it.height }
        val room = if (split == null) rest - card.sumOf { it.height } else minOf(split, h - barH - lower)
        space.density = this
        space.px = if (split == null) lower else 0
        val list = lists.map { it.measure(Constraints.fixed(box.maxWidth, (if (split == null) h - barH else room).coerceAtLeast(0))) }
        layout(box.maxWidth, h) {
            list.forEach { it.place(0, if (split == null) barH else 0) }
            var y = if (split == null) 0 else room
            top.forEach { it.place(0, y); y += it.height }
            y = h - lower
            (card + end).forEach { it.place(0, y); y += it.height }
        }
    }

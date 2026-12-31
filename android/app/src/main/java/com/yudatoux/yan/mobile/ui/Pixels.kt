package com.yudatoux.yan.mobile.ui

import android.os.SystemClock
import androidx.compose.animation.core.withInfiniteAnimationFrameMillis
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import com.yudatoux.yan.mobile.core.PixelAnimation
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

/**
 * 运行中的点阵，和电脑端同一份图案与节奏。group 是动作类别（见 activityGroup）。
 * 格子和间距按物理像素取整，和 pixel-snap.ts 同一个算法：不取整时格子宽窄不一，边缘发虚
 */
@Composable
fun Pixels(group: String, modifier: Modifier = Modifier, color: Color = c.fg) {
    val art = remember(group) { PixelAnimation.of(group) }
    // -1 是系统关了动画
    var now by remember(art) { mutableLongStateOf(0L) }
    LaunchedEffect(art) {
        if (coroutineContext[MotionDurationScale]?.scaleFactor == 0f) { now = -1; return@LaunchedEffect }
        var start = 0L
        while (true) withInfiniteAnimationFrameMillis {
            if (start == 0L) start = it
            // 30 帧足够，不必跟着高刷屏每帧重画
            if (it - start - now >= 32) now = it - start
        }
    }
    val density = LocalDensity.current
    val gap = density.density.roundToInt().coerceAtLeast(1)
    val small = (density.density * 2).roundToInt().coerceAtLeast(1)
    val cell = if (art.size == 5) small else ((small * 5 + gap * 2) / 3f).roundToInt().coerceAtLeast(1)
    val full = small * 5 + gap * 4
    val out = remember { FloatArray(2) }
    Canvas(modifier.size(with(density) { full.toDp() })) {
        val from = ((full - cell * art.size - gap * (art.size - 1)) / 2).toFloat()
        val time = now
        for (i in art.cells.indices) {
            if (time < 0) { out[0] = when (art.cells[i]) { '.' -> PixelAnimation.OFF; '#' -> 1f; else -> PixelAnimation.STILL }; out[1] = 1f } else art.at(i, time, out)
            val side = cell * out[1]
            val inset = (cell - side) / 2
            drawRect(color, Offset(from + i % art.size * (cell + gap) + inset, from + i / art.size * (cell + gap) + inset), Size(side, side), alpha = out[0])
        }
    }
}

/** 阶段常在几百毫秒内来回切换，每个图案至少停留 650ms，和电脑端一致 */
@Composable
fun held(next: String): String {
    var shown by remember { mutableStateOf(next) }
    val since = remember { longArrayOf(SystemClock.uptimeMillis()) }
    LaunchedEffect(next) {
        if (next == shown) return@LaunchedEffect
        delay((since[0] + 650 - SystemClock.uptimeMillis()).coerceAtLeast(0))
        shown = next
        since[0] = SystemClock.uptimeMillis()
    }
    return shown
}

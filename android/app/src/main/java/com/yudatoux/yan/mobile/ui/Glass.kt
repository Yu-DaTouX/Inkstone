package com.yudatoux.yan.mobile.ui

import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

/** 玻璃背后的画面：消息流边画边录在 layer 里。moved 读一下滚动状态，滚动时玻璃才会跟着重画 */
class Backdrop(val layer: GraphicsLayer, val moved: () -> Unit) { var at by mutableStateOf(Offset.Zero) }

val LocalBackdrop = compositionLocalOf<Backdrop?> { null }

fun Modifier.backdrop(to: Backdrop) = onGloballyPositioned { to.at = it.positionInRoot() }.drawWithContent {
    to.layer.record { this@drawWithContent.drawContent() }
    drawLayer(to.layer)
}

/** 和电脑端输入框同一套：底色 65%（深色 60%），背后模糊 28。安卓 12 以前没有模糊，透出来的字会和输入的字叠在一起，用实底 */
@Composable
fun Modifier.glass(shape: Shape, surface: Color, base: Color, dark: Boolean): Modifier {
    val behind = LocalBackdrop.current
    if (behind == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return clip(shape).background(surface)
    val blurred = rememberGraphicsLayer()
    var at by remember { mutableStateOf(Offset.Zero) }
    return onGloballyPositioned { at = it.positionInRoot() }.clip(shape).drawBehind {
        behind.moved()
        // CSS 的 blur 写的是标准差，这里的半径约是它的 1.7 倍
        val radius = 48.dp.toPx()
        blurred.renderEffect = BlurEffect(radius, radius, TileMode.Clamp)
        blurred.record {
            drawRect(base)
            translate(behind.at.x - at.x, behind.at.y - at.y) { drawLayer(behind.layer) }
        }
        drawLayer(blurred)
        drawRect(surface, alpha = if (dark) .6f else .65f)
    }.solid()
}

/** 输入框下面那道缝里不露半截字；三键导航和键盘那一段整块遮掉 */
fun Modifier.footFade(color: Color, bar: WindowInsets) = drawBehind {
    val end = size.height - bar.getBottom(this)
    val top = end - 28.dp.toPx()
    drawRect(Brush.verticalGradient(0f to color.copy(alpha = 0f), .8f to color, startY = top, endY = end), Offset(0f, top), Size(size.width, size.height - top))
}

/** 浮在消息上面的卡片自己接住触摸，点空白处不会点到后面的消息 */
fun Modifier.solid() = pointerInput(Unit) {}

/** 消息流末尾要让开的高度。测量时写、测量时读，输入框长高时不用重组 */
class DockSpace : PaddingValues {
    var px by mutableIntStateOf(0)
    var density by mutableStateOf<Density?>(null)
    override fun calculateBottomPadding(): Dp = density?.run { px.toDp() } ?: 0.dp
    override fun calculateTopPadding() = 0.dp
    override fun calculateLeftPadding(layoutDirection: LayoutDirection) = 0.dp
    override fun calculateRightPadding(layoutDirection: LayoutDirection) = 0.dp
}

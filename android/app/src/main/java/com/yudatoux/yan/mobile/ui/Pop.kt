package com.yudatoux.yan.mobile.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.*
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties

/** 屏幕够宽、正在双栏：菜单从按钮旁边弹出，不再从屏幕底下升起来 */
val LocalRoomy = compositionLocalOf { false }

/** 记着按钮在窗口里的位置，菜单照着它摆 */
class Spot { var at by mutableStateOf(IntRect.Zero) }

fun Modifier.spot(spot: Spot) = onGloballyPositioned { spot.at = it.boundsInWindow().roundToIntRect() }

/** 贴着按钮：靠右的按钮右边对齐，靠左的左边对齐；下面放不下就放到上面 */
internal fun popAt(spot: IntRect, window: IntSize, pop: IntSize, gap: Int, edge: Int): IntOffset {
    val x = if (spot.center.x > window.width / 2) spot.right - pop.width else spot.left
    val below = spot.bottom + gap
    val y = if (below + pop.height + edge <= window.height) below else spot.top - gap - pop.height
    return IntOffset(x.coerceIn(edge, (window.width - pop.width - edge).coerceAtLeast(edge)), y.coerceIn(edge, (window.height - pop.height - edge).coerceAtLeast(edge)))
}

private val ROOM = 32.dp

/** 菜单和小面板：双栏时是按钮旁的浮层，手机上是底部弹层。title 只在底部弹层里显示，浮层挨着按钮不用再说一遍 */
@Composable
fun Panel(spot: Spot?, title: String?, onClose: () -> Unit, width: Dp = 232.dp, scroll: Boolean = true, onBack: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    if (spot == null || spot.at.isEmpty || !LocalRoomy.current) return Sheet(title, onClose, scroll = scroll) {
        androidx.activity.compose.BackHandler(enabled = onBack != null) { onBack?.invoke() }
        content()
    }
    val density = LocalDensity.current
    var from by remember { mutableStateOf(TransformOrigin.Center) }
    val place = remember(spot, density) {
        object : PopupPositionProvider {
            override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset = with(density) {
                val room = ROOM.roundToPx()
                val size = IntSize(popupContentSize.width - room * 2, popupContentSize.height - room * 2)
                val at = popAt(spot.at, windowSize, size, 4.dp.roundToPx(), 12.dp.roundToPx())
                from = TransformOrigin(((spot.at.center.x - at.x).toFloat() / size.width).coerceIn(0f, 1f), if (at.y >= spot.at.center.y) 0f else 1f)
                at - IntOffset(room, room)
            }
        }
    }
    val fg = c.fg
    val tall = LocalConfiguration.current.screenHeightDp
    Popup(place, onBack ?: onClose, PopupProperties(focusable = true, clippingEnabled = false)) {
        val shown = remember { Animatable(0f) }
        LaunchedEffect(Unit) { shown.animateTo(1f, Motion.pop()) }
        // 浮层窗口只有内容那么大，四周留出 ROOM 画影子，摆放时再扣掉
        CompositionLocalProvider(LocalContentColor provides fg) { On(Plane.Lift) {
            Column(
                Modifier.pointerInput(Unit) { detectTapGestures { onClose() } }.graphicsLayer { alpha = shown.value; val s = .94f + .06f * shown.value; scaleX = s; scaleY = s; transformOrigin = from }.padding(ROOM).width(width).heightIn(max = (tall - 120).coerceAtLeast(200).dp)
                    .lifted(R.pill, c.dark, high = true).clip(R.pill).background(c.surface).pointerInput(Unit) { detectTapGestures {} }.then(if (scroll) Modifier.verticalScroll(rememberScrollState()) else Modifier).padding(8.dp), content = content
            )
        } }
    }
}

/** 菜单里两组之间留一段空，不画线 */
@Composable
fun PanelLine() = Spacer(Modifier.height(10.dp))

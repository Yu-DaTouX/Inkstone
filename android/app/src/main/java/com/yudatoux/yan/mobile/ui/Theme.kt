package com.yudatoux.yan.mobile.ui

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * 界面分三层：Desk 是桌面（列表、设置），Paper 是摊在上面的纸（会话），Lift 是浮起来的东西（输入框、菜单、弹层）。
 * 浅色靠灰底托白纸，浮起的靠影子；深色看不见影子，改成越靠上越亮。每层的 bg 是底，surface 是放在它上面的一块，muted 是凹进去的槽
 */
enum class Plane { Desk, Paper, Lift }
private class Shade(val bg: Color, val surface: Color, val muted: Color)

class Palette(
    val bg: Color, val surface: Color, val muted: Color, val fg: Color, val fg2: Color, val fg3: Color, val line: Color, val line2: Color, val on: Color,
    val primary: Color, val onPrimary: Color, val accent: Color, val accentText: Color, val ask: Color, val askText: Color, val askBg: Color,
    val ok: Color, val fail: Color, val failBg: Color, val add: Color, val del: Color, val onAccent: Color, val dark: Boolean
) {
    internal var planes = emptyList<Palette>()
    fun on(plane: Plane) = planes[plane.ordinal]
}

private fun planes(desk: Shade, paper: Shade, lift: Shade, make: (Shade) -> Palette): Palette {
    val all = listOf(desk, paper, lift).map(make)
    all.forEach { it.planes = all }
    return all[0]
}

private val Light = planes(
    Shade(Color(0xFFECECEE), Color.White, Color(0xFFE0E0E3)), Shade(Color.White, Color.White, Color(0xFFF2F2F4)), Shade(Color.White, Color.White, Color(0xFFF2F2F4))
) { Palette(
    it.bg, it.surface, it.muted, Color(0xFF18181B), Color(0xFF52525B), Color(0xFF5C5C65), Color(0x1418181B), Color(0x1F18181B), Color.White,
    Color(0xFF18181B), Color.White, Color(0xFF2462A8), Color(0xFF1B4E8A), Color(0xFFFAB219), Color(0xFF734500), Color(0xFFFDF1D6),
    Color(0xFF009300), Color(0xFFB53030), Color(0xFFFCEBEB), Color(0xFF14792B), Color(0xFFB01C48), Color.White, false
) }
private fun night(desk: Shade, paper: Shade, lift: Shade) = planes(desk, paper, lift) { Palette(
    it.bg, it.surface, it.muted, Color(0xFFF4F4F5), Color(0xFFBABAC0), Color(0xFFABABB3), Color(0x14FFFFFF), Color(0x29FFFFFF), Color(0xFF47474D),
    Color(0xFFF4F4F5), Color(0xFF18181B), Color(0xFF5E9FE8), Color(0xFF85B9F2), Color(0xFFFAB219), Color(0xFFDB9300), Color(0xFF332A17),
    Color(0xFF0CA30C), Color(0xFFEC7E7E), Color(0xFF382325), Color(0xFF32D74B), Color(0xFFFF5C7C), Color(0xFF141414), true
) }
private val Dark = night(Shade(Color(0xFF0A0A0B), Color(0xFF1B1B1E), Color(0xFF232326)), Shade(Color(0xFF1B1B1E), Color(0xFF29292D), Color(0xFF29292D)), Shade(Color(0xFF29292D), Color(0xFF29292D), Color(0xFF1B1B1E)))
private val Oled = night(Shade(Color.Black, Color(0xFF101012), Color(0xFF18181A)), Shade(Color(0xFF101012), Color(0xFF1D1D20), Color(0xFF1D1D20)), Shade(Color(0xFF1D1D20), Color(0xFF1D1D20), Color(0xFF101012)))

val LocalPalette = staticCompositionLocalOf { Light }
val c: Palette @Composable @ReadOnlyComposable get() = LocalPalette.current

/** 里面的内容换到另一层，底色和槽色跟着换 */
@Composable
fun On(plane: Plane, content: @Composable () -> Unit) = CompositionLocalProvider(LocalPalette provides c.on(plane), content = content)

/** 套在一起的圆角：外层减去留白就是里层。形状是方圆角，对应 CSS 的 corner-shape: squircle */
object R {
    val sm = Squircle(6.dp)
    val ctl = Squircle(16.dp)
    val row = Squircle(20.dp)
    val box = Squircle(22.dp)
    val xl = Squircle(26.dp)
    val pill = Squircle(28.dp)
    val paper = Squircle(38.dp)
}

/**
 * 浮起来的样子，放在 clip 和 background 前面。high 给输入框和菜单，否则给卡片和按钮。
 * 浅色是贴边一圈极淡的描边加两层影子；深色的影子几乎看不见，靠上缘一道亮边
 */
fun Modifier.lifted(shape: Shape, dark: Boolean, high: Boolean = false): Modifier {
    fun Modifier.cast(blur: Dp, down: Dp, color: Long) = dropShadow(shape, Shadow(blur, Color(color), offset = DpOffset(0.dp, down)))
    return if (dark) (if (high) cast(36.dp, 14.dp, 0x99000000) else cast(12.dp, 4.dp, 0x59000000)).border(1.dp, Brush.verticalGradient(0f to Color(0x17FFFFFF), .5f to Color(0x08FFFFFF), 1f to Color.Transparent), shape)
    else (if (high) cast(28.dp, 10.dp, 0x1C18181B).cast(6.dp, 2.dp, 0x0D18181B) else cast(10.dp, 3.dp, 0x0D18181B).cast(2.dp, 1.dp, 0x0D18181B)).border(.5.dp, Color(0x1A18181B), shape)
}

/** 按下去轻轻一缩 */
@Composable
fun Modifier.sink(touch: InteractionSource): Modifier {
    val down by touch.collectIsPressedAsState()
    val scale by animateFloatAsState(if (down) .97f else 1f, Motion.mid(), label = "press")
    return graphicsLayer { scaleX = scale; scaleY = scale }
}

/** 角上用 |x|⁴+|y|⁴=1 的曲线，比同半径的圆弧更方 */
class Squircle(private val radius: Dp, private val bottom: Boolean = true, private val top: Boolean = true) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val r = minOf(with(density) { radius.toPx() }, size.minDimension / 2)
        val w = size.width
        val h = size.height
        val path = Path().apply {
            if (top) {
                moveTo(0f, r)
                corner { (x, y) -> r - r * y to r - r * x }
                corner { (x, y) -> w - r + r * x to r - r * y }
            } else { moveTo(0f, 0f); lineTo(w, 0f) }
            if (bottom) {
                corner { (x, y) -> w - r + r * y to h - r + r * x }
                corner { (x, y) -> r - r * x to h - r + r * y }
            } else { lineTo(w, h); lineTo(0f, h) }
            close()
        }
        return Outline.Generic(path)
    }

    private inline fun Path.corner(at: (Pair<Float, Float>) -> Pair<Float, Float>) = CURVE.forEach { val (x, y) = at(it); lineTo(x, y) }

    private companion object {
        val CURVE = List(17) { val t = it / 16.0 * Math.PI / 2; Math.sqrt(Math.sin(t)).toFloat() to Math.sqrt(Math.cos(t).coerceAtLeast(0.0)).toFloat() }
    }
}

/** 贴底的输入框、按钮离屏幕边的距离：和左右差不多宽，手势条正好落在缝里，不压边框；键盘弹出时收紧。双栏时输入框在纸里面，四边一样宽 */
@Composable
fun bottomGap(): Dp = if (LocalRoomy.current) 10.dp else with(LocalDensity.current) {
    if (WindowInsets.ime.getBottom(this) > 0) 8.dp
    else (WindowInsets.navigationBars.getBottom(this) - WindowInsets.tappableElement.getBottom(this)).toDp().coerceIn(12.dp, 16.dp)
}

/** 和电脑端 --dur-* 一致：小变化匀速、进出对称；整页滑动用 300ms 缓入缓出 */
object Motion {
    fun <V> quick() = tween<V>(100, easing = LinearEasing)
    fun <V> mid() = tween<V>(160, easing = LinearEasing)
    /** 菜单从按钮处展开：起步快、收尾慢 */
    fun <V> pop() = tween<V>(180, easing = CubicBezierEasing(.2f, .8f, .2f, 1f))
    fun <V> slide() = tween<V>(300, easing = CubicBezierEasing(.42f, 0f, .58f, 1f))
}

/** 手势导航的小白条直接盖在内容上，不留空；三键导航的按键区不让开就点不到，仍然避让 */
@Composable
fun bottomBar(): WindowInsets = WindowInsets.tappableElement.union(WindowInsets.ime).only(WindowInsetsSides.Bottom)

/** 页面顶栏的高度，每页都一样，推页面时才不会跳 */
val BAR = 64.dp

/**
 * 行高写多少就占多少：默认会裁掉首末行的行距，中文回退字体又比西文高，同一个字号的行会忽高忽低。
 * CENTER 给单行的界面文字；READ 给成段的正文和代码——中西文字体的升部降部不同，按 0.84 分配行距时两者基线恰好重合（行高要不小于 1.45 倍字号）
 */
private val CENTER = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None)
private val READ = LineHeightStyle(LineHeightStyle.Alignment(.84f), LineHeightStyle.Trim.None)
private fun type(size: Int, line: Int, weight: FontWeight? = null, family: FontFamily? = null, fit: LineHeightStyle = CENTER) =
    TextStyle(fontSize = size.sp, lineHeight = line.sp, fontWeight = weight, fontFamily = family, lineHeightStyle = fit, platformStyle = PlatformTextStyle(includeFontPadding = false))

object T {
    val hero = type(26, 34, FontWeight.SemiBold)
    val head = type(22, 30, FontWeight.SemiBold)
    val title = type(17, 23, FontWeight.SemiBold)
    val body = type(16, 26, fit = READ)
    val row = type(16, 23)
    val item = type(15, 21)
    val small = type(13, 18)
    val tiny = type(12, 16)
    val mono = type(13, 19, family = FontFamily.Monospace, fit = READ)
    val code = type(12, 18, family = FontFamily.Monospace, fit = READ)
}

@Composable
fun InkstoneTheme(dark: Boolean, oled: Boolean = false, content: @Composable () -> Unit) {
    val p = if (oled) Oled else if (dark) Dark else Light
    val base = if (dark || oled) darkColorScheme() else lightColorScheme()
    val lift = p.on(Plane.Lift)
    val scheme = base.copy(
        primary = p.primary, onPrimary = p.onPrimary, background = p.bg, onBackground = p.fg, surface = p.surface, onSurface = p.fg, onSurfaceVariant = p.fg2,
        surfaceVariant = p.muted, surfaceContainer = lift.surface, surfaceContainerLow = lift.surface, surfaceContainerHigh = lift.surface, surfaceContainerHighest = lift.muted,
        surfaceContainerLowest = p.surface, secondaryContainer = p.muted, onSecondaryContainer = p.fg, outline = p.line2, outlineVariant = p.line, error = p.fail, surfaceTint = Color.Transparent
    )
    CompositionLocalProvider(LocalPalette provides p) {
        MaterialTheme(colorScheme = scheme) { CompositionLocalProvider(LocalContentColor provides p.fg, LocalTextStyle provides T.item, content = content) }
    }
}

@Composable
fun Ic(icon: ImageVector, size: Dp = 20.dp, tint: Color = LocalContentColor.current, label: String? = null, modifier: Modifier = Modifier) =
    Icon(icon, label, modifier.size(size), tint)

@Composable
fun IconBtn(icon: ImageVector, label: String, enabled: Boolean = true, tint: Color = c.fg2, size: Dp = 21.dp, onClick: () -> Unit) =
    Press(enabled, onClick) { Ic(icon, size, if (enabled) tint else tint.copy(alpha = .35f), label) }

/** 点按范围 48dp，看得见的只有中间 40dp：按压的底色也只铺在这一块，不会冒出一圈 */
@Composable
private fun Press(enabled: Boolean, onClick: () -> Unit, content: @Composable () -> Unit) {
    val touch = remember { MutableInteractionSource() }
    Box(Modifier.size(48.dp).sink(touch).clickable(touch, null, enabled, role = Role.Button, onClick = onClick), Alignment.Center) {
        Box(Modifier.size(40.dp).clip(R.pill).indication(touch, ripple()), Alignment.Center) { content() }
    }
}

/** 纯文字按钮。系统默认按下去是胶囊形，和别的控件对不上 */
@Composable
fun TextBtn(text: String, color: Color = c.fg2, style: TextStyle = T.item, enabled: Boolean = true, onClick: () -> Unit) =
    TextButton(onClick, enabled = enabled, shape = R.ctl) { Text(text, color = if (enabled) color else color.copy(alpha = .4f), style = style, fontWeight = FontWeight.Medium) }

/** 内容滚到顶栏下面时渐隐，不被一刀切断；停在最上面时没有。inset 是上面被状态栏盖住的一段，整段遮掉 */
fun Modifier.topFade(color: Color, scrolled: () -> Float, inset: Dp = 0.dp) = drawWithContent {
    drawContent()
    val top = inset.toPx()
    // 键盘弹出时消息区会被压到没有高度，这时渐变笔刷会退回纯黑
    val h = minOf(12.dp.toPx(), size.height - top)
    if (h <= 0f) return@drawWithContent
    val part = (scrolled() / h).coerceIn(0f, 1f)
    if (part > 0f) {
        drawRect(color, size = Size(size.width, top), alpha = part)
        drawRect(Brush.verticalGradient(listOf(color, color.copy(alpha = 0f)), startY = top, endY = top + h), Offset(0f, top), Size(size.width, h), alpha = part)
    }
}
fun LazyListState.scrolled() = if (firstVisibleItemIndex > 0) Float.MAX_VALUE else firstVisibleItemScrollOffset.toFloat()

/** 右边还有内容时渐隐，看得出可以横着滑 */
fun Modifier.endFade(color: Color, left: () -> Float) = drawWithContent {
    drawContent()
    val w = 28.dp.toPx()
    val part = (left() / w).coerceIn(0f, 1f)
    if (part > 0f) drawRect(Brush.horizontalGradient(listOf(color.copy(alpha = 0f), color), startX = size.width - w, endX = size.width), Offset(size.width - w, 0f), Size(w, size.height), alpha = part)
}

/** 页面角上的按钮 */
@Composable
fun RoundBtn(icon: ImageVector, label: String, enabled: Boolean = true, onClick: () -> Unit) =
    Press(enabled, onClick) { Ic(icon, 21.dp, if (enabled) c.fg else c.fg3, label) }

@Composable
fun BackBtn(onBack: () -> Unit) = RoundBtn(Icons.Back, "返回", onClick = onBack)

/** 砚的标识，和应用图标同一个形 */
@Composable
fun Logo(size: Dp, color: Color = c.fg) = Icon(Icons.Logo, null, Modifier.size(size), color)

enum class Kind { Primary, Plain, Danger }

@Composable
fun Btn(text: String, modifier: Modifier = Modifier, kind: Kind = Kind.Plain, enabled: Boolean = true, onClick: () -> Unit) {
    val shape = R.ctl
    val pad = PaddingValues(horizontal = 16.dp, vertical = 8.dp)
    val at = modifier.heightIn(min = 44.dp)
    val colors = when (kind) {
        Kind.Primary -> ButtonDefaults.buttonColors(c.primary, c.onPrimary)
        Kind.Plain -> ButtonDefaults.buttonColors(c.muted, c.fg, c.muted, c.fg.copy(alpha = .4f))
        Kind.Danger -> ButtonDefaults.buttonColors(c.failBg, c.fail, c.failBg, c.fail.copy(alpha = .4f))
    }
    Button(onClick, at, enabled, shape, colors, contentPadding = pad) { Text(text, style = T.item, fontWeight = FontWeight.Medium) }
}

@Composable
fun Note(text: String, modifier: Modifier = Modifier, color: Color = c.fg3) = Text(text, modifier, color, style = T.small)

@Composable
fun Spinner(size: Dp = 16.dp, color: Color = c.accent) = CircularProgressIndicator(Modifier.size(size), color, strokeWidth = 2.dp)

@Composable
fun Card(modifier: Modifier = Modifier, pad: Dp = 16.dp, content: @Composable ColumnScope.() -> Unit) {
    val back = c.surface
    On(Plane.Paper) { Column(modifier.fillMaxWidth().clip(R.xl).background(back).padding(pad), content = content) }
}

@Composable
fun Row2(
    text: String, detail: String? = null, icon: ImageVector? = null, danger: Boolean = false, enabled: Boolean = true, selected: Boolean = false, lines: Int = 2,
    onLongClick: (() -> Unit)? = null, trailing: @Composable (RowScope.() -> Unit)? = null, onClick: () -> Unit
) {
    val color = (if (danger) c.fail else c.fg).let { if (enabled) it else it.copy(alpha = .4f) }
    Row(
        Modifier.fillMaxWidth().clip(R.row).background(if (selected) c.muted else Color.Transparent)
            .combinedClickable(enabled = enabled, onLongClick = onLongClick, onClick = onClick, role = Role.Button).heightIn(min = 52.dp).padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (icon != null) { Ic(icon, tint = if (danger) color else c.fg2.copy(alpha = color.alpha)); Spacer(Modifier.width(14.dp)) }
        Column(Modifier.weight(1f)) {
            Text(text, color = color, style = T.item, maxLines = lines, overflow = TextOverflow.Ellipsis)
            if (!detail.isNullOrBlank()) Text(detail, color = c.fg3, style = T.small, maxLines = lines, overflow = TextOverflow.Ellipsis)
        }
        if (trailing != null) { Spacer(Modifier.width(10.dp)); trailing() }
    }
}

@Composable
fun ToggleRow(text: String, detail: String? = null, on: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) = Row2(
    text, detail, enabled = enabled, trailing = {
        Switch(on, null, enabled = enabled, colors = SwitchDefaults.colors(checkedTrackColor = c.accent, checkedThumbColor = Color.White, uncheckedTrackColor = c.muted, uncheckedBorderColor = c.line2, uncheckedThumbColor = c.fg3))
    }
) { onChange(!on) }

private val THUMB = Squircle(16.dp)
private val THUMB_LOW = Squircle(13.dp)

internal fun segmentColumns(count: Int, available: Int, cell: Int): Int {
    val fit = (available / cell.coerceAtLeast(1)).coerceAtLeast(1)
    val rows = (count + fit - 1) / fit
    return ((count + rows - 1) / rows.coerceAtLeast(1)).coerceAtLeast(1)
}

@Composable
fun <V> Segmented(options: List<Pair<V, String>>, value: V?, modifier: Modifier = Modifier, enabled: Boolean = true, low: Boolean = false, onChange: (V) -> Unit) = BoxWithConstraints(modifier) {
    val measure = rememberTextMeasurer()
    // 用选中态的字重给每项留宽，切换选项时整组不会跳行。
    val style = T.small.copy(fontWeight = FontWeight.SemiBold)
    val widest = options.maxOfOrNull { measure.measure(it.second, style, softWrap = false).size.width } ?: 0
    val columns = with(LocalDensity.current) {
        segmentColumns(options.size, constraints.maxWidth - (if (low) 3.dp else 4.dp).roundToPx() * 2, widest + 4.dp.roundToPx() * 2)
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        options.chunked(columns).forEach { row -> SegmentRow(row, value, Modifier.fillMaxWidth(), enabled, low, onChange) }
    }
}

@Composable
private fun <V> SegmentRow(options: List<Pair<V, String>>, value: V?, modifier: Modifier, enabled: Boolean, low: Boolean, onChange: (V) -> Unit) = Row(
    modifier.clip(if (low) R.ctl else R.row).background(c.muted).padding(if (low) 3.dp else 4.dp).height(IntrinsicSize.Min)
) {
    val thumb = if (low) THUMB_LOW else THUMB
    options.forEach { (key, label) ->
        val on = key == value
        Box(
            Modifier.weight(1f).fillMaxHeight().then(if (on) Modifier.lifted(thumb, c.dark) else Modifier).clip(thumb).background(if (on) c.on else Color.Transparent)
                .clickable(enabled = enabled, role = Role.RadioButton) { if (!on) onChange(key) }.semantics { selected = on }.heightIn(min = if (low) 32.dp else 42.dp).padding(horizontal = 4.dp, vertical = if (low) 4.dp else 8.dp),
            contentAlignment = Alignment.Center
        ) { Text(label, color = (if (on) c.fg else c.fg2).copy(alpha = if (enabled) 1f else .5f), style = T.small, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal, textAlign = TextAlign.Center, maxLines = 2) }
    }
}

/** 底部弹层：四边都离开屏幕一点，看得出是浮在上面的一张 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Sheet(title: String?, onClose: () -> Unit, scroll: Boolean = true, content: @Composable ColumnScope.() -> Unit) = ModalBottomSheet(
    onDismissRequest = onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Color.Transparent, contentColor = c.fg, shape = RectangleShape,
    tonalElevation = 0.dp, dragHandle = null, contentWindowInsets = { bottomBar() }
) {
    // 弹层有自己的 Window。系统的三键对比度底色会盖住遮罩，主窗口的 edge-to-edge 对它无效。
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window
    SideEffect {
        if (android.os.Build.VERSION.SDK_INT >= 29) window?.isNavigationBarContrastEnforced = false
    }
    On(Plane.Lift) {
        Column(Modifier.windowInsetsPadding(WindowInsets.statusBars).padding(start = 8.dp, end = 8.dp, top = 8.dp, bottom = 8.dp).fillMaxWidth().lifted(R.xl, c.dark).clip(R.xl).background(c.surface)) {
            Box(Modifier.align(Alignment.CenterHorizontally).padding(top = 9.dp, bottom = if (title == null) 5.dp else 12.dp).size(32.dp, 4.dp).background(c.line2, CircleShape))
            Column((if (scroll) Modifier.verticalScroll(rememberScrollState()) else Modifier).padding(start = 8.dp, end = 8.dp, bottom = 18.dp)) {
                if (title != null) Text(title, Modifier.padding(start = 14.dp, end = 14.dp, bottom = 10.dp), style = T.title, maxLines = 2, overflow = TextOverflow.Ellipsis)
                content()
            }
        }
    }
}

class Confirm(val title: String, val text: String, val action: String, val danger: Boolean = true, val run: () -> Unit)

@Composable
fun ConfirmDialog(ask: Confirm, onClose: () -> Unit) = AlertDialog(
    onDismissRequest = onClose, shape = R.xl, title = { Text(ask.title, style = T.title) }, text = { Text(ask.text, style = T.item, color = c.fg2) },
    confirmButton = { TextBtn(ask.action, if (ask.danger) c.fail else c.accentText) { onClose(); ask.run() } },
    dismissButton = { TextBtn("取消", onClick = onClose) }
)

@Composable
fun TopBar(title: String, subtitle: String? = null, left: @Composable () -> Unit, right: @Composable RowScope.() -> Unit = {}) = Row(
    Modifier.fillMaxWidth().background(c.bg).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)).height(BAR).padding(horizontal = 8.dp),
    verticalAlignment = Alignment.CenterVertically
) {
    left()
    Column(Modifier.weight(1f).padding(horizontal = 6.dp)) {
        Text(title, style = T.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (!subtitle.isNullOrBlank()) Text(subtitle, style = T.small, color = c.fg3, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    right()
}

@Composable
fun noRipple() = remember { MutableInteractionSource() }

fun ago(at: Double): String {
    val min = ((System.currentTimeMillis() - at) / 60_000).toLong()
    return when { at <= 0 -> ""; min < 1 -> "刚刚"; min < 60 -> "$min 分钟"; min < 1440 -> "${min / 60} 小时"; min < 43_200 -> "${min / 1440} 天"; else -> "${min / 43_200} 个月" }
}
/** 今天只写几点，一周内写周几，再远写日期 */
fun resetText(at: Double, now: Long = System.currentTimeMillis()): String {
    val day = java.text.SimpleDateFormat("yyyyMMdd", java.util.Locale.CHINA)
    val date = java.util.Date(at.toLong())
    val form = if (day.format(date) == day.format(java.util.Date(now))) "HH:mm" else if (at - now < 6 * 86_400_000.0) "EEE HH:mm" else "M月d日"
    return java.text.SimpleDateFormat(form, java.util.Locale.CHINA).format(date)
}
fun span(ms: Double): String { val s = (ms / 1000).toLong(); return when { s < 1 -> "不到 1 秒"; s < 60 -> "$s 秒"; s < 3600 -> "${s / 60} 分 ${s % 60} 秒"; else -> "${s / 3600} 小时 ${s % 3600 / 60} 分" } }
fun count(n: Double): String = when { n >= 1e6 -> "%.1fM".format(n / 1e6); n >= 1e3 -> "%.0fK".format(n / 1e3); else -> "%.0f".format(n) }

/** 无边框输入框。提示文字放在输入框自己的语义里，读屏才念得出空输入框是干什么的 */
@Composable
fun Plain(value: String, onChange: (String) -> Unit, hint: String, modifier: Modifier = Modifier, style: TextStyle = T.item, singleLine: Boolean = true, hintLines: Int = 1) {
    // 字符串版本的输入框每次重建都把光标放到开头，回到没写完的草稿时应该接着往后写
    var edit by remember { mutableStateOf(TextFieldValue(value, TextRange(value.length))) }
    // 失焦、选词也会回调；只在文字真的变了时上报，免得把刚发出去已清空的草稿写回来
    var last by remember(value) { mutableStateOf(value) }
    BasicTextField(
        if (edit.text == value) edit else TextFieldValue(value, TextRange(value.length)), { edit = it; val changed = it.text != last; last = it.text; if (changed) onChange(it.text) },
        modifier.fillMaxWidth(), singleLine = singleLine, textStyle = style.copy(color = c.fg), cursorBrush = SolidColor(c.accent),
        decorationBox = { field -> Box { if (value.isEmpty()) Hint(hint, style, hintLines); field() } }
    )
}

/** 只有一行时右缘渐隐，不加省略号：灰字可能是电脑猜的一整句话，点进来会展开 */
@Composable
private fun Hint(text: String, style: TextStyle, lines: Int) {
    var cut by remember { mutableStateOf(false) }
    Text(text, Modifier.endFade(c.surface) { if (cut && lines == 1) Float.MAX_VALUE else 0f }, c.fg3, style = style, maxLines = lines, softWrap = lines > 1, overflow = if (lines == 1) TextOverflow.Clip else TextOverflow.Ellipsis, onTextLayout = { cut = it.hasVisualOverflow })
}

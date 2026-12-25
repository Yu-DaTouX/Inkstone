package com.yudatoux.yan.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** 取自电脑端 tokens.generated.css 的同名变量 */
class Palette(
    val bg: Color, val side: Color, val surface: Color, val muted: Color, val fg: Color, val fg2: Color, val fg3: Color, val line: Color, val line2: Color,
    val primary: Color, val onPrimary: Color, val accent: Color, val accentText: Color, val ask: Color, val askText: Color, val askBg: Color,
    val ok: Color, val fail: Color, val failBg: Color, val add: Color, val del: Color, val onAccent: Color, val stop: Color, val dark: Boolean
)

private val Light = Palette(
    Color(0xFFFAFAFA), Color(0xFFF4F4F5), Color.White, Color(0xFFEFEFF1), Color(0xFF18181B), Color(0xFF52525B), Color(0xFF62626B), Color(0x1A18181B), Color(0x3318181B),
    Color(0xFF18181B), Color.White, Color(0xFF2462A8), Color(0xFF1B4E8A), Color(0xFFFAB219), Color(0xFF734500), Color(0xFFFDF1D6),
    Color(0xFF009300), Color(0xFFB53030), Color(0xFFFCEBEB), Color(0xFF14792B), Color(0xFFB01C48), Color.White, Color(0xFFD03B3B), false
)
private val Dark = Palette(
    Color(0xFF0F0F0F), Color(0xFF141414), Color(0xFF1A1A1A), Color(0xFF242424), Color(0xFFF5F5F5), Color(0xFFBABABA), Color(0xFFABABAB), Color(0x14FFFFFF), Color(0x29FFFFFF),
    Color(0xFFE6E6E6), Color(0xFF141414), Color(0xFF5E9FE8), Color(0xFF85B9F2), Color(0xFFFAB219), Color(0xFFDB9300), Color(0x1FFAB219),
    Color(0xFF0CA30C), Color(0xFFEC7E7E), Color(0x1FEC7E7E), Color(0xFF32D74B), Color(0xFFFF5C7C), Color(0xFF141414), Color(0xFFC94A4A), true
)

val LocalPalette = staticCompositionLocalOf { Light }
val c: Palette @Composable @ReadOnlyComposable get() = LocalPalette.current

/** 和电脑端 --r-* 同一套刻度；形状是方圆角，对应 CSS 的 corner-shape: squircle */
object R {
    val sm = Squircle(6.dp)
    val ctl = Squircle(8.dp)
    val box = Squircle(12.dp)
    val xl = Squircle(16.dp)
    val sheet = Squircle(20.dp, bottom = false)
}

/** 角上用 |x|⁴+|y|⁴=1 的曲线，比同半径的圆弧更方 */
class Squircle(private val radius: Dp, private val bottom: Boolean = true) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val r = minOf(with(density) { radius.toPx() }, size.minDimension / 2)
        val w = size.width
        val h = size.height
        val path = Path().apply {
            moveTo(0f, r)
            corner { (x, y) -> r - r * y to r - r * x }
            corner { (x, y) -> w - r + r * x to r - r * y }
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

/** 手势导航的小白条直接盖在内容上，不留空；三键导航的按键区不让开就点不到，仍然避让 */
@Composable
fun bottomBar(): WindowInsets = WindowInsets.tappableElement.union(WindowInsets.ime).only(WindowInsetsSides.Bottom)

object T {
    val title = TextStyle(fontSize = 17.sp, lineHeight = 23.sp, fontWeight = FontWeight.SemiBold)
    val body = TextStyle(fontSize = 16.sp, lineHeight = 25.sp)
    val item = TextStyle(fontSize = 15.sp, lineHeight = 21.sp)
    val small = TextStyle(fontSize = 13.sp, lineHeight = 18.sp)
    val tiny = TextStyle(fontSize = 12.sp, lineHeight = 16.sp)
}

@Composable
fun InkstoneTheme(dark: Boolean, content: @Composable () -> Unit) {
    val p = if (dark) Dark else Light
    val base = if (dark) darkColorScheme() else lightColorScheme()
    val scheme = base.copy(
        primary = p.primary, onPrimary = p.onPrimary, background = p.bg, onBackground = p.fg, surface = p.surface, onSurface = p.fg, onSurfaceVariant = p.fg2,
        surfaceVariant = p.muted, surfaceContainer = p.surface, surfaceContainerLow = p.surface, surfaceContainerHigh = p.surface, surfaceContainerHighest = p.muted,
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
    IconButton(onClick, enabled = enabled) { Icon(icon, label, Modifier.size(size), if (enabled) tint else tint.copy(alpha = .35f)) }

enum class Kind { Primary, Plain, Danger }

@Composable
fun Btn(text: String, modifier: Modifier = Modifier, kind: Kind = Kind.Plain, enabled: Boolean = true, onClick: () -> Unit) {
    val shape = R.ctl
    val pad = PaddingValues(horizontal = 16.dp, vertical = 8.dp)
    val at = modifier.heightIn(min = 44.dp)
    if (kind == Kind.Primary) Button(onClick, at, enabled, shape, contentPadding = pad) { Text(text, style = T.item, fontWeight = FontWeight.Medium) }
    else OutlinedButton(
        onClick, at, enabled, shape, contentPadding = pad, border = BorderStroke(1.dp, if (kind == Kind.Danger) c.fail.copy(alpha = .5f) else c.line2),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = if (kind == Kind.Danger) c.fail else c.fg)
    ) { Text(text, style = T.item, fontWeight = FontWeight.Medium) }
}

@Composable
fun Note(text: String, modifier: Modifier = Modifier, color: Color = c.fg3) = Text(text, modifier, color, style = T.small)

@Composable
fun Spinner(size: Dp = 16.dp, color: Color = c.accent) = CircularProgressIndicator(Modifier.size(size), color, strokeWidth = 2.dp)

@Composable
fun Card(modifier: Modifier = Modifier, pad: Dp = 14.dp, content: @Composable ColumnScope.() -> Unit) =
    Column(modifier.fillMaxWidth().clip(R.box).background(c.surface).padding(pad), content = content)

@Composable
fun Row2(
    text: String, detail: String? = null, icon: ImageVector? = null, danger: Boolean = false, enabled: Boolean = true, selected: Boolean = false, lines: Int = 2,
    onLongClick: (() -> Unit)? = null, trailing: @Composable (RowScope.() -> Unit)? = null, onClick: () -> Unit
) {
    val color = (if (danger) c.fail else c.fg).let { if (enabled) it else it.copy(alpha = .4f) }
    Row(
        Modifier.fillMaxWidth().clip(R.ctl).background(if (selected) c.muted else Color.Transparent)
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

@Composable
fun <V> Segmented(options: List<Pair<V, String>>, value: V?, modifier: Modifier = Modifier, enabled: Boolean = true, onChange: (V) -> Unit) = Row(
    modifier.clip(R.ctl).background(c.muted).padding(3.dp)
) {
    options.forEach { (key, label) ->
        val on = key == value
        Box(
            Modifier.weight(1f).clip(R.sm).background(if (on) (if (c.dark) Color(0xFF3A3A3A) else c.surface) else Color.Transparent)
                .clickable(enabled = enabled, role = Role.RadioButton) { if (!on) onChange(key) }.heightIn(min = 38.dp).padding(horizontal = 6.dp, vertical = 8.dp),
            contentAlignment = Alignment.Center
        ) { Text(label, color = (if (on) c.fg else c.fg2).copy(alpha = if (enabled) 1f else .5f), style = T.small, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal, maxLines = 1) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Sheet(title: String?, onClose: () -> Unit, scroll: Boolean = true, content: @Composable ColumnScope.() -> Unit) = ModalBottomSheet(
    onDismissRequest = onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = c.surface, contentColor = c.fg, shape = R.sheet, contentWindowInsets = { bottomBar() }
) {
    Column((if (scroll) Modifier.verticalScroll(rememberScrollState()) else Modifier).padding(start = 8.dp, end = 8.dp, bottom = 12.dp)) {
        if (title != null) Text(title, Modifier.padding(start = 14.dp, end = 14.dp, bottom = 10.dp), style = T.title, maxLines = 2, overflow = TextOverflow.Ellipsis)
        content()
    }
}

class Confirm(val title: String, val text: String, val action: String, val danger: Boolean = true, val run: () -> Unit)

@Composable
fun ConfirmDialog(ask: Confirm, onClose: () -> Unit) = AlertDialog(
    onDismissRequest = onClose, shape = R.xl, title = { Text(ask.title, style = T.title) }, text = { Text(ask.text, style = T.item, color = c.fg2) },
    confirmButton = { TextButton({ onClose(); ask.run() }) { Text(ask.action, color = if (ask.danger) c.fail else c.accentText) } },
    dismissButton = { TextButton(onClose) { Text("取消", color = c.fg2) } }
)

@Composable
fun TopBar(title: String, subtitle: String? = null, left: @Composable () -> Unit, right: @Composable RowScope.() -> Unit = {}) = Row(
    Modifier.fillMaxWidth().background(c.bg).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)).height(56.dp).padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically
) {
    left()
    Column(Modifier.weight(1f).padding(horizontal = 6.dp)) {
        Text(title, style = T.item, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (!subtitle.isNullOrBlank()) Text(subtitle, style = T.tiny, color = c.fg3, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    right()
}

@Composable
fun noRipple() = remember { MutableInteractionSource() }

fun ago(at: Double): String {
    val min = ((System.currentTimeMillis() - at) / 60_000).toLong()
    return when { at <= 0 -> ""; min < 1 -> "刚刚"; min < 60 -> "$min 分钟"; min < 1440 -> "${min / 60} 小时"; min < 43_200 -> "${min / 1440} 天"; else -> "${min / 43_200} 个月" }
}
fun span(ms: Double): String { val s = (ms / 1000).toLong(); return when { s < 1 -> "不到 1 秒"; s < 60 -> "$s 秒"; s < 3600 -> "${s / 60} 分 ${s % 60} 秒"; else -> "${s / 3600} 小时 ${s % 3600 / 60} 分" } }
fun count(n: Double): String = when { n >= 1e6 -> "%.1fM".format(n / 1e6); n >= 1e3 -> "%.0fK".format(n / 1e3); else -> "%.0f".format(n) }

/** 无边框输入框。提示文字放在输入框自己的语义里，读屏才念得出空输入框是干什么的 */
@Composable
fun Plain(value: String, onChange: (String) -> Unit, hint: String, modifier: Modifier = Modifier, style: TextStyle = T.item, singleLine: Boolean = true) = BasicTextField(
    value, onChange, modifier.fillMaxWidth(), singleLine = singleLine, textStyle = style.copy(color = c.fg), cursorBrush = SolidColor(c.accent),
    decorationBox = { field -> Box { if (value.isEmpty()) Text(hint, color = c.fg3, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis); field() } }
)

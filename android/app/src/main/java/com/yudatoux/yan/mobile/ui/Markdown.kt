package com.yudatoux.yan.mobile.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.yudatoux.yan.mobile.core.quoteSpot
import org.commonmark.ext.autolink.AutolinkExtension
import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.gfm.tables.TableRow
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.ext.task.list.items.TaskListItemMarker
import org.commonmark.ext.task.list.items.TaskListItemsExtension
import org.commonmark.node.*
import org.commonmark.parser.Parser

private val parser: Parser = Parser.builder().extensions(
    listOf(TablesExtension.create(), StrikethroughExtension.create(), AutolinkExtension.create(), TaskListItemsExtension.create())
).build()

private fun Node.children(): List<Node> = generateSequence(firstChild) { it.next }.toList()

@Composable
fun Markdown(text: String, style: TextStyle = T.body, ink: Ink? = null) {
    val root = remember(text) { parser.parse(text) }
    val spot = remember(root, ink?.quote) {
        ink?.let {
            val leaves = root.leaves()
            quoteSpot(leaves.map(Node::visible), it.quote)?.let { (at, range) -> leaves[at] to range }
        }
    }
    CompositionLocalProvider(LocalInk provides if (ink != null && spot != null) Marked(spot.first, spot.second, ink) else null) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { root.children().forEach { Block(it, style) } }
    }
}

private class Marked(val node: Node, val range: IntRange, val ink: Ink)
private val LocalInk = compositionLocalOf<Marked?> { null }

/** 一段一段看得见的文字。代码块也算上：引文在那里也出现过，就分不清该划哪处 */
private fun Node.leaves(): List<Node> = if (this is Paragraph || this is Heading || this is TableCell || this is FencedCodeBlock || this is IndentedCodeBlock || this is HtmlBlock) listOf(this) else children().flatMap { it.leaves() }
private fun Node.visible(): String = when (this) {
    is FencedCodeBlock -> literal; is IndentedCodeBlock -> literal; is HtmlBlock -> literal
    else -> render(this, null, SpanStyle()).text
}

@Composable
private fun Block(node: Node, style: TextStyle) {
    when (node) {
        is Paragraph -> Rich(node, style)
        is Heading -> Rich(
            node, modifier = Modifier.padding(top = if (node.level <= 2) 6.dp else 2.dp),
            style = style.copy(fontWeight = FontWeight.SemiBold, lineHeight = 1.5.em, fontSize = when (node.level) { 1 -> 20.sp; 2 -> 18.sp; 3 -> 17.sp; else -> style.fontSize })
        )
        is FencedCodeBlock -> Code(node.literal.trimEnd('\n'), node.info.orEmpty().substringBefore(' '))
        is IndentedCodeBlock -> Code(node.literal.trimEnd('\n'), "")
        is HtmlBlock -> Text(node.literal.trim(), style = style, color = c.fg2)
        is ThematicBreak -> HorizontalDivider(color = c.line2)
        is BlockQuote -> {
            val bar = c.line2
            Column(Modifier.drawBehind { drawLine(bar, Offset(1.dp.toPx(), 0f), Offset(1.dp.toPx(), size.height), 3.dp.toPx()) }.padding(start = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                node.children().forEach { Block(it, style.copy(color = c.fg2)) }
            }
        }
        is ListBlock -> Column(verticalArrangement = Arrangement.spacedBy(if (node.isTight) 5.dp else 10.dp)) {
            val start = (node as? OrderedList)?.markerStartNumber ?: 1
            node.children().forEachIndexed { i, item ->
                val parts = item.children()
                val task = parts.firstOrNull() as? TaskListItemMarker
                Row {
                    Text(if (task != null) (if (task.isChecked) "☑" else "☐") else if (node is OrderedList) "${start + i}." else "•", Modifier.widthIn(min = 20.dp).padding(end = 6.dp), color = c.fg3, style = style)
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) { parts.filter { it !is TaskListItemMarker }.forEach { Block(it, style) } }
                }
            }
        }
        is TableBlock -> Table(node)
        else -> node.children().forEach { Block(it, style) }
    }
}

private const val CODE = "code"

/** 行内代码的底色自己画：文字自带的背景会占满整个行高，上下两行连成台阶 */
@Composable
private fun Rich(node: Node, style: TextStyle, modifier: Modifier = Modifier) {
    val text = inline(node)
    val marked = LocalInk.current?.takeIf { it.node === node }
    val back = c.muted
    var laid by remember { mutableStateOf<TextLayoutResult?>(null) }
    // 排好版才知道有几行、要划多久；中途重新折行不重来
    if (marked != null) {
        val ready = laid?.takeIf { it.layoutInput.text == text }
        LaunchedEffect(marked.ink.sweep, ready != null) {
            if (ready != null) marked.ink.sweep.animateTo(1f, tween(sweepMillis(strokes(ready, marked.range, 0f)), easing = LinearEasing))
        }
    }
    Text(text, modifier.drawWithCache {
        val now = laid?.takeIf { it.layoutInput.text == text }
        val boxes = now?.let { codeBoxes(it, text, 2.dp.toPx(), style.fontSize.toPx()) }.orEmpty()
        val lines = if (now != null && marked != null) strokes(now, marked.range, style.fontSize.toPx()) else emptyList()
        val round = CornerRadius(4.dp.toPx())
        onDrawBehind {
            boxes.forEach { drawRoundRect(back, it.topLeft, it.size, round) }
            if (marked != null) markers(lines, marked.ink.color, marked.ink.sweep.value)
        }
    }, style = style, onTextLayout = { laid = it })
}

/** 折行的代码每行一块，两行之间留得出缝 */
private fun codeBoxes(laid: TextLayoutResult, text: AnnotatedString, gap: Float, size: Float): List<Rect> = text.getStringAnnotations(CODE, 0, text.length).flatMap { part ->
    if (part.start >= part.end) emptyList() else strokes(laid, part.start until part.end, size).map { Rect(it.left - gap, it.top, it.right + gap, it.bottom) }
}

@Composable
private fun Table(node: TableBlock) {
    val rows = node.children().flatMap { it.children() }.filterIsInstance<TableRow>().map { row -> row.children().filterIsInstance<TableCell>() }
    val columns = rows.maxOfOrNull { it.size } ?: return
    val line = c.line
    val scroll = rememberScrollState()
    // 按列排版：列宽取内容宽度，超过上限换行；行高由每行最高的格子决定，用自定义布局一次量完
    Box(Modifier.clip(R.ctl).border(1.dp, line, R.ctl).endFade(c.bg) { (scroll.maxValue - scroll.value).toFloat() }.horizontalScroll(scroll)) {
        androidx.compose.ui.layout.Layout(content = {
            rows.forEachIndexed { r, cells ->
                repeat(columns) { i ->
                    Box(Modifier.background(if (r == 0) c.muted else Color.Transparent).drawBehind { drawLine(line, Offset(0f, size.height), Offset(size.width, size.height), 1.dp.toPx()) }.padding(horizontal = 8.dp, vertical = 8.dp), Alignment.CenterStart) {
                        cells.getOrNull(i)?.let { Rich(it, if (r == 0) T.item.copy(fontWeight = FontWeight.SemiBold) else T.item) }
                    }
                }
            }
        }) { items, _ ->
            val max = 240.dp.roundToPx()
            val widths = IntArray(columns) { i -> rows.indices.maxOf { items[it * columns + i].maxIntrinsicWidth(Int.MAX_VALUE) }.coerceAtMost(max) }
            val heights = IntArray(rows.size) { r -> (0 until columns).maxOf { items[r * columns + it].minIntrinsicHeight(widths[it]) } }
            val placed = items.mapIndexed { n, item -> item.measure(androidx.compose.ui.unit.Constraints.fixed(widths[n % columns], heights[n / columns])) }
            layout(widths.sum(), heights.sum()) {
                var y = 0
                heights.forEachIndexed { r, h -> var x = 0; widths.forEachIndexed { i, w -> placed[r * columns + i].place(x, y); x += w }; y += h }
            }
        }
    }
}

@Composable
fun Code(text: String, lang: String) {
    val clipboard = LocalClipboardManager.current
    val scroll = rememberScrollState()
    val drawn = lang.startsWith("yan-") || lang == "mermaid"
    Column(Modifier.fillMaxWidth().clip(R.box).background(c.muted)) {
        Row(Modifier.padding(start = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(if (drawn) "图表（在电脑上可以看到图形）" else lang.ifEmpty { "代码" }, Modifier.weight(1f), c.fg3, style = T.tiny)
            IconBtn(Icons.Copy, "复制代码", size = 16.dp) { clipboard.setText(AnnotatedString(text)) }
        }
        Text(
            text, Modifier.endFade(c.muted) { (scroll.maxValue - scroll.value).toFloat() }.horizontalScroll(scroll).padding(start = 14.dp, end = 14.dp, bottom = 14.dp), softWrap = false,
            maxLines = if (drawn) 6 else Int.MAX_VALUE, style = T.mono
        )
    }
}

@Composable
private fun inline(node: Node): AnnotatedString {
    val link = TextLinkStyles(SpanStyle(color = c.accentText, textDecoration = TextDecoration.Underline))
    val code = SpanStyle(fontFamily = FontFamily.Monospace, fontSize = .88.em)
    return remember(node, link, code) { render(node, link, code) }
}

private fun render(node: Node, link: TextLinkStyles?, code: SpanStyle): AnnotatedString = buildAnnotatedString {
    fun walk(n: Node) {
        when (n) {
            is org.commonmark.node.Text -> append(n.literal)
            is org.commonmark.node.Code -> { pushStringAnnotation(CODE, ""); withStyle(code) { append(n.literal) }; pop() }
            is SoftLineBreak, is HardLineBreak -> append('\n')
            is StrongEmphasis -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { n.children().forEach(::walk) }
            is Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { n.children().forEach(::walk) }
            is Strikethrough -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { n.children().forEach(::walk) }
            // 正文来自模型：只放行网页和邮件链接，intent: 之类能拉起别的 App 的一律当普通文字
            is Link -> if (Regex("^(https?://|mailto:)", RegexOption.IGNORE_CASE).containsMatchIn(n.destination)) withLink(LinkAnnotation.Url(n.destination, link)) { n.children().forEach(::walk) } else n.children().forEach(::walk)
            is Image -> append("[图片${n.children().joinToString("") { (it as? org.commonmark.node.Text)?.literal.orEmpty() }.let { if (it.isEmpty()) "" else "：$it" }}]")
            is HtmlInline -> append(if (n.literal.startsWith("<br", true)) "\n" else n.literal)
            else -> n.children().forEach(::walk)
        }
    }
    node.children().forEach(::walk)
}

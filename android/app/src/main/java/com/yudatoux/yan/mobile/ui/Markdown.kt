package com.yudatoux.yan.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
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
import androidx.compose.ui.unit.sp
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
fun Markdown(text: String, style: TextStyle = T.body) {
    val root = remember(text) { parser.parse(text) }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { root.children().forEach { Block(it, style) } }
}

@Composable
private fun Block(node: Node, style: TextStyle) {
    when (node) {
        is Paragraph -> Text(inline(node), style = style)
        is Heading -> Text(
            inline(node), Modifier.padding(top = if (node.level <= 2) 6.dp else 2.dp),
            style = style.copy(fontWeight = FontWeight.SemiBold, fontSize = when (node.level) { 1 -> 20.sp; 2 -> 18.sp; 3 -> 17.sp; else -> style.fontSize })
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

@Composable
private fun Table(node: TableBlock) {
    val rows = node.children().flatMap { it.children() }.filterIsInstance<TableRow>().map { row -> row.children().filterIsInstance<TableCell>() }
    val columns = rows.maxOfOrNull { it.size } ?: return
    val line = c.line
    // 按列排版：列宽取内容宽度，超过上限换行；行高由每行最高的格子决定，用自定义布局一次量完
    Box(Modifier.clip(R.ctl).border(1.dp, line, R.ctl).horizontalScroll(rememberScrollState())) {
        androidx.compose.ui.layout.Layout(content = {
            rows.forEachIndexed { r, cells ->
                repeat(columns) { i ->
                    Box(Modifier.background(if (r == 0) c.muted else Color.Transparent).drawBehind { drawLine(line, Offset(0f, size.height), Offset(size.width, size.height), 1.dp.toPx()) }.padding(horizontal = 12.dp, vertical = 8.dp), Alignment.CenterStart) {
                        cells.getOrNull(i)?.let { Text(inline(it), style = T.item, fontWeight = if (r == 0) FontWeight.SemiBold else null) }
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
    val drawn = lang.startsWith("yan-") || lang == "mermaid"
    Column(Modifier.fillMaxWidth().clip(R.box).background(c.muted)) {
        Row(Modifier.padding(start = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(if (drawn) "图表（在电脑上可以看到图形）" else lang.ifEmpty { "代码" }, Modifier.weight(1f), c.fg3, style = T.tiny)
            IconBtn(Icons.Copy, "复制代码", size = 16.dp) { clipboard.setText(AnnotatedString(text)) }
        }
        Text(
            text, Modifier.horizontalScroll(rememberScrollState()).padding(start = 14.dp, end = 14.dp, bottom = 14.dp), softWrap = false,
            maxLines = if (drawn) 6 else Int.MAX_VALUE, style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 20.sp)
        )
    }
}

@Composable
private fun inline(node: Node): AnnotatedString {
    val link = TextLinkStyles(SpanStyle(color = c.accentText, textDecoration = TextDecoration.Underline))
    val code = SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 14.sp, background = c.muted)
    return remember(node, link, code) {
        buildAnnotatedString {
            fun walk(n: Node) {
                when (n) {
                    is org.commonmark.node.Text -> append(n.literal)
                    is org.commonmark.node.Code -> withStyle(code) { append(n.literal) }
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
    }
}

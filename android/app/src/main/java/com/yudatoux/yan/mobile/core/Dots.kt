package com.yudatoux.yan.mobile.core

/** 点阵屏的一屏内容。cells 按行存 OFF / FILL / INK */
class DotGrid(val cols: Int, val rows: Int, val cells: ByteArray) {
    operator fun get(x: Int, y: Int) = cells[y * cols + x]
    companion object { const val OFF: Byte = 0; const val FILL: Byte = 1; const val INK: Byte = 2 }
}

/** 每个字 7 行；宽度各自不同 */
private val GLYPHS = mapOf(
    '0' to ".###.|#...#|#...#|#...#|#...#|#...#|.###.",
    '1' to ".#.|##.|.#.|.#.|.#.|.#.|###",
    '2' to ".###.|#...#|....#|..##.|.#...|#....|#####",
    '3' to ".###.|#...#|....#|..##.|....#|#...#|.###.",
    '4' to "...#.|..##.|.#.#.|#..#.|#####|...#.|...#.",
    '5' to "#####|#....|####.|....#|....#|#...#|.###.",
    '6' to ".###.|#....|#....|####.|#...#|#...#|.###.",
    '7' to "#####|....#|...#.|...#.|..#..|..#..|..#..",
    '8' to ".###.|#...#|#...#|.###.|#...#|#...#|.###.",
    '9' to ".###.|#...#|#...#|.####|....#|....#|.###.",
    '%' to "##..#|##..#|...#.|..#..|.#...|#..##|#..##",
    '.' to ".|.|.|.|.|.|#",
    '-' to "....|....|....|####|....|....|....",
    '✓' to "........|.......#|......#.|#....#..|.#..#...|..##....|........",
).mapValues { it.value.split('|') }

private const val TEXT_ROWS = 7

/** 放大时百分号仍用小号，垫在右下 */
private fun sizeOf(c: Char, scale: Int) = if (c == '%') 1 else scale
private fun textCols(text: String, scale: Int) = text.filter(GLYPHS::containsKey).let { t -> t.sumOf { GLYPHS.getValue(it).first().length * sizeOf(it, scale) } + (t.length - 1).coerceAtLeast(0) * scale }
/** 底部刻度连同上面的空行：宽裕时 3 行刻度，紧的时候 2 行 */
private fun gaugeRows(rows: Int, scale: Int) = if (rows >= TEXT_ROWS * scale + 5) 5 else 3

/** 点距（dp）和字的放大倍数 */
data class DotFit(val pitch: Float, val scale: Int)

/** 并排的几块屏用同一种点距和字号，取都放得下的那个 */
fun dotFit(texts: List<String>, width: Int, height: Int, gauge: Boolean): DotFit {
    for (scale in 3 downTo 1) {
        val pitch = minOf(4f, width / (texts.maxOf { textCols(it, scale) } + .5f), height / (TEXT_ROWS * scale + if (gauge) 3f else 0f))
        if (scale == 1 || pitch >= 3.4f) return DotFit(pitch.coerceAtLeast(1.5f), scale)
    }
    error("unreachable")
}

/** 一屏：上面是字，底下是点亮 gauge 这么多的刻度；没有刻度时传 null */
fun dotScreen(text: String, cols: Int, rows: Int, scale: Int, gauge: Double?, center: Boolean): DotGrid {
    val cells = ByteArray(cols * rows)
    fun put(x: Int, y: Int, value: Byte) { if (x in 0 until cols && y in 0 until rows) cells[y * cols + x] = value }
    val foot = if (gauge == null) 0 else gaugeRows(rows, scale)
    if (gauge != null) {
        // 用了一点就要看得见，没用完就不能铺满
        val lit = when { gauge <= 0 -> 0; gauge >= 1 -> cols; else -> (gauge * cols).toInt().coerceIn(1, cols - 1) }
        for (y in rows - (foot + 1) / 2 until rows) for (x in 0 until lit) put(x, y, DotGrid.FILL)
    }
    var left = if (center) (cols - textCols(text, scale)) / 2 else 0
    val top = ((rows - foot - TEXT_ROWS * scale) / 2).coerceAtLeast(0)
    for (c in text) {
        val glyph = GLYPHS[c] ?: continue
        val size = sizeOf(c, scale)
        glyph.forEachIndexed { y, line -> line.forEachIndexed { x, dot -> if (dot == '#') for (dy in 0 until size) for (dx in 0 until size) put(left + x * size + dx, top + (scale - size) * TEXT_ROWS + y * size + dy, DotGrid.INK) } }
        left += glyph.first().length * size + scale
    }
    return DotGrid(cols, rows, cells)
}

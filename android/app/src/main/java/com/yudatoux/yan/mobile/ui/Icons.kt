package com.yudatoux.yan.mobile.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

private fun icon(path: String): Lazy<ImageVector> = lazy(LazyThreadSafetyMode.NONE) {
    ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        .addPath(addPathNodes(path), stroke = SolidColor(Color.Black), strokeLineWidth = 1.75f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round).build()
}

private fun circle(x: Double, y: Double, r: Double) = "M${x - r} ${y}a$r $r 0 1 0 ${2 * r} 0a$r $r 0 1 0 ${-2 * r} 0Z"

object Icons {
    val Logo: ImageVector by lazy(LazyThreadSafetyMode.NONE) {
        ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 316f, viewportHeight = 316f)
            .addPath(addPathNodes("M32 70L144 158L32 246M176 246H284"), stroke = SolidColor(Color.Black), strokeLineWidth = 44f, strokeLineCap = StrokeCap.Square, strokeLineJoin = StrokeJoin.Miter).build()
    }
    val Outline by icon("M4 6h1M4 12h1M4 18h1M9 6h11M9 12h11M9 18h8")
    val Filter by icon("M4 7h16M7 12h10M10 17h4")
    val Code by icon("M8.500 7L3.500 12l5 5M15.500 7l5 5-5 5")
    val Menu by icon("M4 7h16M4 12h16M4 17h10")
    val More by icon(circle(12.0, 5.0, .6) + circle(12.0, 12.0, .6) + circle(12.0, 19.0, .6))
    val Plus by icon("M12 5v14M5 12h14")
    val Search by icon(circle(11.0, 11.0, 6.5) + "M20 20l-4.2-4.2")
    val Send by icon("M12 19V5M6 11l6-6 6 6")
    val Fill by icon("M17.500 17.500L7 7M7 16V7h9")
    val Image by icon("M5 4h14a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 5 4ZM4 17l5-5 4 4 3-3 4.500 4.500" + circle(15.5, 8.5, 1.3))
    val Close by icon("M6 6l12 12M18 6L6 18")
    val Back by icon("M20 12H5M11 5.500l-6.500 6.500 6.500 6.500")
    val Up by icon("M6 14.500l6-6 6 6")
    val Down by icon("M6 9.500l6 6 6-6")
    val Right by icon("M9.500 6l6 6-6 6")
    val Check by icon("M5 12.500l4.500 4.500L19 7.500")
    val Pin by icon("M9 4h6M10 4v6l-3 4h10l-3-4V4M12 14v6")
    val Archive by icon("M3.500 5h17v4h-17ZM5 9v10h14V9M10 13h4")
    val Restore by icon("M8.500 13.500L4 9l4.500-4.500M4 9h10a5.500 5.500 0 0 1 0 11h-3")
    val Trash by icon("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5.500M14 11v5.500")
    val Edit by icon("M4 20l1-4.500L16 4.500l3.500 3.500L8.500 19ZM13.500 7l3.500 3.500")
    val Compress by icon("M4 14h6v6M20 10h-6V4M14 10l6-6M4 20l6-6")
    val Branch by icon("M6 8.500v7M18 8.500c0 5-6 4-11.500 7.500" + circle(6.0, 6.0, 2.5) + circle(6.0, 18.0, 2.5) + circle(18.0, 6.0, 2.5))
    val Panel by icon("M4 4h7v9H4ZM15 4h5v5h-5ZM15 13h5v7h-5ZM4 17h7v3H4Z")
    val Settings by icon("M4 7h9M17 7h3M4 17h3M11 17h9" + circle(15.0, 7.0, 2.0) + circle(9.0, 17.0, 2.0))
    val Shield by icon("M12 3l7.500 2.500V11c0 5-3 8-7.500 10-4.500-2-7.500-5-7.500-10V5.500ZM8.800 12l2.300 2.300 4.200-4.300")
    val Ask by icon("M4 5h16v11h-9l-4.500 4V16H4ZM8.500 10.500h.01M12 10.500h.01M15.500 10.500h.01")
    val Copy by icon("M9 9h11v11H9ZM5.500 15H4V4h11v1.500")
    val File by icon("M6 3h8l5 5v13H6ZM14 3v5h5M9 13h7M9 17h5")
    val Tool by icon("M5 7l5 5-5 5M12.500 17.500H19")
    val Brain by icon("M9 17.500a6 6 0 1 1 6 0V19H9ZM10 22h4")
    val Star by icon("M12 4l2.500 5.200 5.600.800-4 4 .9 5.600L12 17l-5 2.600.9-5.600-4-4 5.600-.800Z")
    val Zap by icon("M13 3L5 13.500h6L10 21l8.500-11h-6Z")
    val Monitor by icon("M3.500 4.500h17v11.500h-17ZM8.500 20h7M12 16v4")
    val Scan by icon("M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M4 12h16")
    val Refresh by icon("M20 11a8 8 0 0 0-14.500-3.500L4 9M4 4.500V9h4.500M4 13a8 8 0 0 0 14.500 3.500L20 15M20 19.500V15h-4.500")
    val Alert by icon(circle(12.0, 12.0, 8.5) + "M12 8v4.500M12 16h.01")
    val Folder by icon("M3.500 5.500h6l2 2.500h9V19h-17Z")
    val ToEnd by icon("M12 5v14M6 13l6 6 6-6")
    val Bot by icon("M5 9h14v10H5ZM12 9V5M9.500 13.500v1M14.500 13.500v1M2.500 13v2M21.500 13v2")
}

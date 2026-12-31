// Auto-generated from src/shared/pixel-animations.ts and Terminal.css by scripts/gen-pixel-kotlin.mjs. Do not edit manually.
package com.yudatoux.yan.mobile.core

object PixelsGenerated {
    /** 每三个数一帧：位置、不透明度、缩放 */
    val keyframes: Map<String, FloatArray> = mapOf(
        "blink" to floatArrayOf(0f, 0.15f, 1f, 0.18f, 1f, 1f, 0.42f, 1f, 1f, 0.62f, 0.15f, 1f, 1f, 0.15f, 1f),
        "pulse" to floatArrayOf(0f, 0.15f, 0.6f, 0.25f, 1f, 1f, 0.7f, 0.15f, 0.6f, 1f, 0.15f, 0.6f),
        "type" to floatArrayOf(0f, 0.15f, 1f, 0.06f, 1f, 1f, 0.4f, 0.4f, 1f, 1f, 0.15f, 1f),
        "hold" to floatArrayOf(0f, 0.15f, 1f, 0.14f, 1f, 1f, 0.72f, 1f, 1f, 0.92f, 0.15f, 1f, 1f, 0.15f, 1f),
        "erase" to floatArrayOf(0f, 1f, 1f, 0.12f, 1f, 1f, 0.28f, 0.15f, 1f, 0.86f, 0.15f, 1f, 1f, 1f, 1f),
        "cursor" to floatArrayOf(0f, 1f, 1f, 0.45f, 1f, 1f, 0.55f, 0.15f, 1f, 1f, 0.15f, 1f)
    )
    val animations: Map<String, PixelAnimation> = mapOf(
        "orbit" to PixelAnimation("012/7.3/654", "blink", 950, 110),
        "think" to PixelAnimation("212/101/212", "pulse", 1500, 200),
        "retry" to PixelAnimation("076/1.5/234", "blink", 800, 100),
        "compact" to PixelAnimation("000/111/000", "blink", 1300, 250),
        "waiting" to PixelAnimation("0.0/0.0/0.0", "cursor", 1600, 0),
        "stop" to PixelAnimation(".../.#./...", "blink", 1000, 0),
        "await" to PixelAnimation("...../#..../.#.../#.000/.....", "cursor", 1000, 0),
        "pending" to PixelAnimation("...../#..../.#.../#.012/.....", "hold", 1300, 220),
        "reply" to PixelAnimation("01234/...../56789/...../abc..", "type", 1900, 90),
        "read" to PixelAnimation("00000/1111./22222/333../4444.", "blink", 1500, 200),
        "command" to PixelAnimation("...../01234/.0123/01234/.....", "blink", 1100, 130),
        "code" to PixelAnimation("...../.#2#./#.1.#/.#0#./.....", "hold", 1200, 200),
        "edit" to PixelAnimation("####./01234/01234/01234/###..", "blink", 1200, 160),
        "create" to PixelAnimation("..1../..0../10#01/..0../..1..", "hold", 1300, 200),
        "delete" to PixelAnimation("edcba/...../98765/...../43210", "erase", 1900, 80),
        "search" to PixelAnimation(".##../#01#./#12#./.###./....#", "blink", 1100, 180),
        "list" to PixelAnimation("0.000/...../1.111/...../2.22.", "hold", 1500, 250),
        "web" to PixelAnimation(".###./#012#/#012#/#012#/.###.", "blink", 1200, 200),
        "fetch" to PixelAnimation("..0../..1../.222./#.3.#/#####", "blink", 1200, 150),
        "agent" to PixelAnimation("00.11/00.11/..#../33.22/33.22", "blink", 1600, 400),
        "todo" to PixelAnimation("...../....4/...3./0.2../.1...", "hold", 1500, 130),
        "question" to PixelAnimation(".123./0...4/..65./...../..7..", "hold", 1700, 110),
        "mcp" to PixelAnimation("...../##.10/##.../##.10/.....", "blink", 1000, 160),
        "browser" to PixelAnimation("#####/0..../.1.../..2../...3.", "hold", 1400, 180),
        "image" to PixelAnimation("...00/...00/.1.../222../33333", "hold", 1700, 220),
        "memSearch" to PixelAnimation("...../...../...../#012#/#####", "blink", 1100, 160),
        "memRead" to PixelAnimation("..2../..1../..0../#...#/#####", "blink", 1100, 160),
        "memWrite" to PixelAnimation("..0../..1../..2../#333#/#####", "blink", 1200, 150),
        "memUpdate" to PixelAnimation("...../...../...../#012#/#####", "erase", 1400, 160),
        "memForget" to PixelAnimation("....3/....2/...1./#..0#/#####", "blink", 1200, 160)
    )
    val groups: Map<String, String> = mapOf(
        "pending" to "pending",
        "awaitReply" to "await",
        "think" to "think",
        "reply" to "reply",
        "work" to "orbit",
        "command" to "command",
        "code" to "code",
        "read" to "read",
        "edit" to "edit",
        "create" to "create",
        "delete" to "delete",
        "search" to "search",
        "list" to "list",
        "web" to "web",
        "fetch" to "fetch",
        "agent" to "agent",
        "todo" to "todo",
        "question" to "question",
        "mcp" to "mcp",
        "browser" to "browser",
        "image" to "image",
        "other" to "orbit",
        "memSearch" to "memSearch",
        "memRead" to "memRead",
        "memWrite" to "memWrite",
        "memUpdate" to "memUpdate",
        "memForget" to "memForget",
        "waiting" to "waiting",
        "retrying" to "retry",
        "compacting" to "compact",
        "stopping" to "stop"
    )
}

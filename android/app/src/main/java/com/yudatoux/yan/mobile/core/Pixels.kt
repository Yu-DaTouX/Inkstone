package com.yudatoux.yan.mobile.core

/** 点阵动画：逐行字符，'.' 熄灭、'#' 常亮、0–9 / a–z 是相位。数据由电脑端生成，见 PixelsGenerated */
class PixelAnimation(art: String, val keyframe: String, val period: Int, val step: Int) {
    val size = art.indexOf('/')
    val cells = art.replace("/", "")

    /** 第 index 格在动画开始 ms 毫秒后的样子；还没轮到的格子停在底色 */
    fun at(index: Int, ms: Long, out: FloatArray) {
        val char = cells[index]
        out[1] = 1f
        if (char == '.') { out[0] = OFF; return }
        if (char == '#') { out[0] = 1f; return }
        val passed = ms - char.digitToInt(36) * step
        if (passed < 0) { out[0] = BASE; return }
        val frames = PixelsGenerated.keyframes.getValue(keyframe)
        val part = (passed % period).toFloat() / period
        var i = 0
        while (i + 6 < frames.size && frames[i + 3] <= part) i += 3
        val span = frames[i + 3] - frames[i]
        val t = if (span <= 0f) 1f else ease((part - frames[i]) / span)
        out[0] = frames[i + 1] + (frames[i + 4] - frames[i + 1]) * t
        out[1] = frames[i + 2] + (frames[i + 5] - frames[i + 2]) * t
    }

    companion object {
        const val OFF = .08f
        private const val BASE = .15f
        /** 系统关了动画时，会动的格子统一停在这个亮度 */
        const val STILL = .7f

        /** CSS 的 ease-in-out，逐段套用，和浏览器的关键帧一致 */
        private val curve = FloatArray(65).also { table ->
            fun axis(t: Float, a: Float, b: Float) = 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t
            for (i in table.indices) {
                val x = i / 64f
                var low = 0f
                var high = 1f
                repeat(20) { val mid = (low + high) / 2; if (axis(mid, .42f, .58f) < x) low = mid else high = mid }
                table[i] = axis((low + high) / 2, 0f, 1f)
            }
        }
        internal fun ease(x: Float): Float {
            val at = x.coerceIn(0f, 1f) * 64
            val i = at.toInt().coerceAtMost(63)
            return curve[i] + (curve[i + 1] - curve[i]) * (at - i)
        }

        fun of(group: String) = PixelsGenerated.animations.getValue(PixelsGenerated.groups[group] ?: "orbit")
    }
}

private val QUESTION = setOf("question", "ask", "ask_user", "ask_question", "ask_user_question")
private val BROWSER = Regex("(^|[\\s;&|(])yan(\\.cmd|\\.exe)?\\s+browser\\b")
private val IMAGE = Regex("(^|[\\s;&|(])yan(\\.cmd|\\.exe)?\\s+image\\s+(generate|edit)\\b")

/** 这次调用算哪一类动作，决定用哪个点阵。和 src/shared/live-activity.ts、网页版 categoryOf 同一套规则 */
fun activityGroup(call: ToolCall): String {
    val n = call.name.lowercase()
    if (n == "memory") return when (call.arg("action")) {
        "write" -> if (call.arg("id").isNotEmpty()) "memUpdate" else "memWrite"
        "forget" -> "memForget"; "read" -> "memRead"; else -> "memSearch"
    }
    if (call.status == "pending") return "pending"
    if (call.name.startsWith("mcp__")) return "mcp"
    if (n in QUESTION) return "question"
    val command = call.arg("command", "CommandLine", "cmd", "script", "code")
    if (BROWSER.containsMatchIn(command)) return "browser"
    if (IMAGE.containsMatchIn(command)) return "image"
    return when {
        n == "codemode" -> "code"
        n == "bash" || n == "shell" || "command" in n || n == "exec" -> "command"
        n == "read" || n == "read_file" || n == "view" -> "read"
        n == "edit" || n == "multiedit" || n == "multi_edit" || n == "apply_patch" || n == "str_replace" -> "edit"
        n == "write" || n == "write_file" || n == "create" -> "create"
        n == "grep" || n == "glob" || n == "find" || n == "search" -> "search"
        n == "ls" || n == "list" || n == "list_dir" -> "list"
        n.startsWith("web") || n == "fetch" -> "web"
        n == "task" || n == "agent" || "subagent" in n -> "agent"
        "todo" in n -> "todo"
        else -> "other"
    }
}

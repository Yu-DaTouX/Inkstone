package com.yudatoux.yan.mobile.core

enum class Reminder { Ask, Done }

data class Reminders(val ask: Boolean = false, val done: Boolean = false) {
    val enabled get() = ask || done
    fun with(kind: Reminder, on: Boolean) = when (kind) {
        Reminder.Ask -> copy(ask = on)
        Reminder.Done -> copy(done = on)
    }
    fun shouldNotify(kind: Reminder, foreground: Boolean, silent: Boolean): Boolean =
        !foreground && !silent && when (kind) {
            Reminder.Ask -> ask
            Reminder.Done -> done
        }
}

/** 常驻通知和 Now Bar 上的那一条。since 只在亲眼看到它开始时才有，不然计时会从连上那一刻算起 */
data class LiveTask(val sid: String, val title: String, val asking: Boolean, val more: Int, val done: Int, val total: Int, val step: String?, val since: Long?)

/** 等你处理的优先，其次是最近有动静的 */
fun liveTask(runners: List<Runner>, questions: List<Question>, sessions: List<SessionItem>, plans: Map<String, List<Todo>>, since: Map<String, Long>): LiveTask? {
    val running = runningIds(runners)
    val asked = questions.firstNotNullOfOrNull { q -> q.sessionId?.takeIf { it in running } }
    val byId = sessions.associateBy { it.id }
    val sid = asked ?: running.maxByOrNull { byId[it]?.at ?: 0.0 } ?: return null
    val plan = plans[sid].orEmpty()
    return LiveTask(
        sid, byId[sid]?.label ?: "未命名会话", asked != null, running.size - 1, plan.count { it.state == "done" }, plan.size,
        runners.firstOrNull { it.sessionId == sid && it.busy }?.phase
            ?: plan.firstOrNull { it.state != "done" && it.state != "pending" }?.text?.ifBlank { null }, since[sid]
    )
}

fun runningIds(runners: List<Runner>): Set<String> = runners.filter { it.busy }.mapNotNull { it.sessionId }.toSet()

/** 小组件里的一行 */
data class GlanceRow(val sid: String, val title: String, val mark: Mark, val project: String)

/** 归档的不出现；要你管的在前，其余按时间 */
fun glanceRows(sessions: List<SessionItem>, limit: Int, mark: (SessionItem) -> Mark, project: (SessionItem) -> String): List<GlanceRow> =
    sessions.filter { it.archivedAt == null }.map { it to mark(it) }.sortedWith(compareBy<Pair<SessionItem, Mark>> { it.second }.thenByDescending { it.first.at }).take(limit).map { (s, m) ->
        GlanceRow(s.id, s.label, m, project(s))
    }

/** 浏览器分享时标题在 subject、网址在 text，两个都要；很多应用把标题又写进正文，不重复 */
fun sharedText(subject: String?, text: String?): String {
    val head = subject?.trim().orEmpty()
    val body = text?.trim().orEmpty()
    return (if (head.isEmpty() || head in body) body else if (body.isEmpty()) head else "$head\n$body").take(SHARED_MAX)
}
const val SHARED_MAX = 20_000

/** open 的账号用点阵屏画，lines 只占一行字 */
data class QuotaPlan(val open: List<QuotaCard>, val lines: List<QuotaCard>)

/** 第一个账号总是展开；先保证其余账号各有一行，还有余地再把它们也展开 */
fun quotaPlan(cards: List<QuotaCard>, height: Int): QuotaPlan {
    if (height < GLANCE_TALL) return QuotaPlan(cards.take(1), emptyList())
    var room = height - 16 - QUOTA_OPEN
    val rest = cards.drop(1).take((room / QUOTA_LINE).coerceAtLeast(0))
    room -= rest.size * QUOTA_LINE
    val more = rest.filter { it.windows.isNotEmpty() }.take(room / (QUOTA_OPEN - QUOTA_LINE))
    return QuotaPlan(cards.take(1) + more, rest - more.toSet())
}
/** 小组件不到这个高度按一行画 */
const val GLANCE_TALL = 130
const val QUOTA_LINE = 28
private const val QUOTA_OPEN = 104

/** 放不下时留用得最多的几个，顺序不变 */
fun QuotaCard.tightest(limit: Int): List<QuotaWindow> = windows.sortedByDescending { it.percent }.take(limit).toSet().let { kept -> windows.filter { it in kept } }

/** 离重置还有多久 */
fun left(ms: Double): String {
    val min = (ms / 60_000).toLong()
    return when { min < 1 -> "即将重置"; min < 60 -> "$min 分钟后重置"; min < 48 * 60 -> "${min / 60} 小时后重置"; else -> "${min / 1440} 天后重置" }
}

package com.yudatoux.yan.mobile

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Bundle
import android.text.format.DateFormat
import android.text.format.DateUtils
import android.view.View
import android.widget.RemoteViews
import androidx.compose.runtime.snapshotFlow
import com.yudatoux.yan.mobile.core.*
import com.yudatoux.yan.mobile.ui.ago
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Date

/** 桌面小组件：只看状态和跳转，不在这里批准任何操作。版式按实际高度选，各家桌面一格的高度能差出一半 */
abstract class GlanceWidget : AppWidgetProvider() {
    protected abstract suspend fun refresh(model: AppModel, from: Long)

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val model = (context.applicationContext as InkstoneApp).model
        val from = System.currentTimeMillis()
        // 刚启动时手里什么都没有，留着上一次画的
        if (!model.booting) Widgets.render(context, model)
        // 系统定时叫醒时进程可能刚启动或解冻，手里的状态是旧的：等电脑答一次再画。广播最多给 10 秒
        val pending = goAsync()
        model.scope.launch {
            try {
                withTimeoutOrNull(8_000) {
                    snapshotFlow { model.booting }.first { !it }
                    if (model.client != null && !model.unauthorized) refresh(model, from)
                }
                Widgets.render(context, model)
            } finally { pending.finish() }
        }
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        val model = (context.applicationContext as InkstoneApp).model
        if (!model.booting) Widgets.render(context, model)
    }
}

/** 会话。两个类画法一样，只为在系统的添加列表里各占一个默认尺寸 */
open class SessionsWidget : GlanceWidget() {
    override suspend fun refresh(model: AppModel, from: Long) {
        model.loadSnapshot()
        snapshotFlow { model.syncedAt }.first { it >= from }
    }
}
class SessionsBar : SessionsWidget()

/** 账号额度 */
open class QuotaWidget : GlanceWidget() {
    override suspend fun refresh(model: AppModel, from: Long) {
        model.client?.let { c -> try { model.readQuota(c) } catch (cause: CancellationException) { throw cause } catch (_: Exception) {} }
    }
}
class QuotaBar : QuotaWidget()

object Widgets {
    /** 点阵屏上的一句：大字、说明、字的颜色，gauge 是底部刻度点亮的比例 */
    data class Headline(val text: String, val caption: String, val color: Int, val gauge: Double? = null)
    /** 画面取决于这些；没变就不重画 */
    data class Look(val head: Headline, val time: String, val rows: List<GlanceRow>, val owner: String?, val task: LiveTask?, val offline: String?, val quota: Quota?)

    private const val MOST = 8

    fun look(context: Context, model: AppModel): Look {
        val owner = model.connection?.id
        val offline = when {
            model.booting -> "正在连接…"
            owner == null -> "还没有连接电脑"
            model.unauthorized -> "配对已失效"
            !model.liveIndex || model.stalled -> "未连接"
            else -> null
        }
        val none = Headline("--", "未连接", INK)
        if (model.booting || owner == null || model.unauthorized) return Look(none, "", emptyList(), null, null, offline, null)
        // 断开后不知道还在不在跑，只有未读是确定的
        val rows = glanceRows(model.sessions, Int.MAX_VALUE, { s -> model.mark(s).takeIf { offline == null || it == Mark.Unread } ?: Mark.None }, model::projectName)
        val task = model.focus.takeIf { offline == null }
        val ask = model.questions.size
        val busy = runningIds(model.runners).size
        val unread = rows.count { it.mark == Mark.Unread }
        val head = when {
            offline != null -> none
            ask > 0 -> Headline("$ask", "等你处理", ASK)
            busy > 0 -> Headline("$busy", "在跑", RUNNING, task?.takeIf { it.total > 0 }?.let { it.done.toDouble() / it.total })
            unread > 0 -> Headline("$unread", "未读", USED)
            else -> Headline("✓", "都做完了", INK)
        }
        return Look(head, clock(context, model.syncedAt), rows.take(MOST), owner, task, offline, model.quota)
    }

    private fun clock(context: Context, at: Long) = if (DateUtils.isToday(at)) DateFormat.getTimeFormat(context).format(Date(at)) else ago(at.toDouble()) + "前"

    private fun ids(context: Context, vararg kinds: Class<*>): IntArray {
        val manager = AppWidgetManager.getInstance(context) ?: return IntArray(0)
        return kinds.flatMap { manager.getAppWidgetIds(ComponentName(context, it)).toList() }.toIntArray()
    }
    fun showsQuota(context: Context) = ids(context, QuotaWidget::class.java, QuotaBar::class.java).isNotEmpty()

    fun render(context: Context, model: AppModel) {
        val look = look(context, model)
        ids(context, SessionsWidget::class.java, SessionsBar::class.java).forEach { put(context, it) { _, h -> sessions(context, look, h) } }
        ids(context, QuotaWidget::class.java, QuotaBar::class.java).forEach { put(context, it) { w, h -> quota(context, look, w, h) } }
    }

    private fun put(context: Context, id: Int, build: (Int, Int) -> RemoteViews) {
        val manager = AppWidgetManager.getInstance(context)
        val size = manager.getAppWidgetOptions(id)
        fun of(width: String, height: String) = build(size.getInt(width, 0).takeIf { it > 0 } ?: 320, size.getInt(height, 0))
        // 横屏是最宽最矮，竖屏是最窄最高
        manager.updateAppWidget(id, RemoteViews(
            of(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT),
            of(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
        ))
    }

    private fun views(context: Context, layout: Int) = RemoteViews(context.packageName, layout)

    // ---------- 点阵屏 ----------

    // 位图不跟着系统深浅色变，所以屏固定是深底，这几个颜色两种桌面通用
    private val INK = 0xFFF4F4F5.toInt()
    private val OFF = 0xFF2B2B30.toInt()
    private val USED = 0xFF4C8DDB.toInt()
    private val RUNNING = 0xFF2FB457.toInt()
    private val ASK = 0xFFFAB219.toInt()
    private val HIGH = 0xFFE5534B.toInt()

    // 点距常常正好是除出来的，直接取整会因浮点误差少一行
    private fun count(room: Int, fit: DotFit) = (room / fit.pitch + .01f).toInt().coerceAtLeast(1)

    /** width、height 是能用的 dp */
    private fun dots(context: Context, head: Headline, width: Int, height: Int, fit: DotFit, center: Boolean = false): Bitmap {
        val grid = dotScreen(head.text, count(width, fit), count(height, fit), fit.scale, head.gauge, center)
        val metrics = context.resources.displayMetrics
        val step = fit.pitch * metrics.density
        val bitmap = Bitmap.createBitmap(metrics, (grid.cols * step).toInt(), (grid.rows * step).toInt(), Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        for (y in 0 until grid.rows) for (x in 0 until grid.cols) {
            val cell = grid[x, y]
            // 没到告急时刻度用蓝色，字用白色；其余情况两者同色
            paint.color = when (cell) { DotGrid.INK -> head.color; DotGrid.FILL -> if (head.color == INK) USED else head.color; else -> OFF }
            canvas.drawCircle((x + .5f) * step, (y + .5f) * step, step * if (cell == DotGrid.OFF) .24f else .43f, paint)
        }
        return bitmap
    }

    // ---------- 会话 ----------

    private const val HERO = 52
    private const val ROW = 36

    private fun sessions(context: Context, look: Look, height: Int): RemoteViews = views(context, R.layout.widget_sessions).apply {
        val top = look.rows.firstOrNull()
        val task = look.task?.takeIf { it.sid == top?.sid }
        setImageViewBitmap(R.id.widget_dots, dots(context, look.head, 72, height - 16 - 34, dotFit(listOf(look.head.text), 72, height - 16 - 34, look.head.gauge != null), center = true))
        setTextViewText(R.id.widget_caption, look.head.caption)
        setTextViewText(R.id.widget_title, top?.title ?: look.offline ?: "还没有会话")
        val note = task?.step ?: top?.project.orEmpty()
        setViewVisibility(R.id.widget_note, if (note.isEmpty()) View.GONE else View.VISIBLE)
        setTextViewText(R.id.widget_note, note)
        setTextViewText(R.id.widget_tail, if (task != null && task.total > 0) "${task.done}/${task.total}" else look.time)
        setOnClickPendingIntent(android.R.id.background, Notifier.intent(context, look.owner.takeIf { top != null }, top?.sid))
        setViewVisibility(R.id.widget_new, if (look.owner == null) View.GONE else View.VISIBLE)
        if (look.owner != null) setOnClickPendingIntent(R.id.widget_new, Notifier.newTask(context, look.owner))
        removeAllViews(R.id.widget_rows)
        if (look.owner != null) look.rows.drop(1).take(((height - 16 - HERO) / ROW).coerceAtLeast(0)).forEach { row ->
            addView(R.id.widget_rows, views(context, R.layout.widget_row).apply {
                setTextViewText(R.id.row_title, row.title)
                val (dot, says) = when (row.mark) { Mark.Ask -> R.drawable.dot_ask to "等你处理"; Mark.Running -> R.drawable.dot_running to "运行中"; Mark.Unread -> R.drawable.dot_unread to "未读"; Mark.None -> 0 to null }
                setViewVisibility(R.id.row_dot, if (dot == 0) View.GONE else View.VISIBLE)
                if (dot != 0) { setImageViewResource(R.id.row_dot, dot); setContentDescription(R.id.row_dot, says) }
                setOnClickPendingIntent(R.id.row, Notifier.intent(context, look.owner, row.sid))
            })
        }
    }

    // ---------- 额度 ----------

    private fun quota(context: Context, look: Look, width: Int, height: Int): RemoteViews = views(context, R.layout.widget_quota).apply {
        // 登录了但没有额度可看的账号不占地方；电脑上正在用的排前面
        val cards = look.quota?.cards.orEmpty().filter { it.windows.isNotEmpty() || it.balance?.amount != null || it.error != null }.sortedByDescending { it.active }
        setOnClickPendingIntent(android.R.id.background, if (look.owner == null) Notifier.intent(context, null) else Notifier.quota(context, look.owner))
        removeAllViews(R.id.widget_rows)
        setViewVisibility(R.id.widget_status, if (cards.isEmpty()) View.VISIBLE else View.GONE)
        setViewVisibility(R.id.widget_rows, if (cards.isEmpty()) View.GONE else View.VISIBLE)
        if (cards.isEmpty()) return@apply setTextViewText(R.id.widget_status, look.offline ?: if (look.quota == null) "正在读取额度…" else "没有可显示的账号额度")
        val time = clock(context, look.quota!!.checkedAt.toLong())
        val plan = quotaPlan(cards, height)
        val tall = height >= GLANCE_TALL
        val each = (height - 16 - plan.lines.size * QUOTA_LINE) / plan.open.size - if (tall) QUOTA_LINE else 0
        plan.open.forEachIndexed { i, card ->
            addView(R.id.widget_rows, views(context, if (tall) R.layout.widget_quota_open else R.layout.widget_quota_bar).apply {
                setTextViewText(R.id.quota_title, card.title)
                setTextViewText(R.id.quota_side, if (i == 0) time else "")
                removeAllViews(R.id.quota_screens)
                val screens = screens(card, if (tall && width >= 330) 3 else 2)
                val room = (width - 16 - (if (tall) 0 else 92) - 6 * (screens.size - 1)) / screens.size - 16
                val fit = dotFit(screens.map { it.first.text }, room, each - 34, screens.any { it.first.gauge != null })
                screens.forEach { (head, reset) ->
                    addView(R.id.quota_screens, views(context, R.layout.widget_screen).apply {
                        setTextViewText(R.id.screen_label, head.caption)
                        setTextViewText(R.id.screen_note, if (room >= 125) reset else "")
                        setImageViewBitmap(R.id.screen_dots, dots(context, head, room, each - 34, fit))
                        setContentDescription(R.id.screen_dots, head.text)
                    })
                }
            })
        }
        plan.lines.forEach { card ->
            addView(R.id.widget_rows, views(context, R.layout.widget_quota_line).apply {
                setTextViewText(R.id.quota_title, card.title)
                val tight = card.tightest(1).firstOrNull()
                setTextViewText(R.id.quota_side, if (tight != null) "${tight.label} 已用 ${tight.percent}%" else card.balance?.amount?.let { "%.2f %s".format(it, card.balance.currency) } ?: "读不到")
                setTextColor(R.id.quota_side, context.getColor(if (tight != null && tight.high) R.color.widget_fail else R.color.widget_fg2))
            })
        }
    }

    private val QuotaWindow.high get() = exceeded || percent >= 90

    private fun screens(card: QuotaCard, limit: Int): List<Pair<Headline, String>> = when {
        card.windows.isNotEmpty() -> card.tightest(limit).map { w ->
            Headline("${w.percent}%", "${w.label} 已用", if (w.high) HIGH else INK, w.percent / 100.0) to w.resetAt?.let { left(it - System.currentTimeMillis()) }.orEmpty()
        }
        card.balance?.amount != null -> listOf(Headline(if (card.balance.amount < 1000) "%.2f".format(card.balance.amount) else "%.0f".format(card.balance.amount), card.balance.label.ifEmpty { "余额" }, INK) to card.balance.currency)
        else -> listOf(Headline("--", "读不到", INK) to "")
    }
}

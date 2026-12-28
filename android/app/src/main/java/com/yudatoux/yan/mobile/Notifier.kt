package com.yudatoux.yan.mobile

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.os.Bundle
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.yudatoux.yan.mobile.core.LiveTask
import com.yudatoux.yan.mobile.core.Question
import com.yudatoux.yan.mobile.core.Reminder

object Notifier {
    const val KEEP = "keep"
    private const val ASK = "ask"
    private const val DONE = "done"
    private const val LIVE = "live"

    fun channels(context: Context) {
        context.getSystemService(NotificationManager::class.java).createNotificationChannels(listOf(
            NotificationChannel(ASK, "等你操作", NotificationManager.IMPORTANCE_HIGH).apply { description = "审批和提问" },
            NotificationChannel(DONE, "任务完成", NotificationManager.IMPORTANCE_DEFAULT),
            // 最低一级的渠道不能进状态栏和 Now Bar，所以和「保持连接」分开
            NotificationChannel(LIVE, "任务进度", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
            NotificationChannel(KEEP, "保持连接", NotificationManager.IMPORTANCE_MIN).apply { setShowBadge(false) }
        ))
    }

    fun allowed(context: Context) = Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun noticeIntent(context: Context, owner: String, session: String?): Intent = Intent(context, NoticeActivity::class.java).setAction("$owner:$session")
        .putExtra("connection", owner).putExtra("session", session).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    fun newTaskIntent(context: Context, owner: String): Intent = Intent(context, NoticeActivity::class.java).setAction("$owner:new")
        .putExtra("connection", owner).putExtra("new", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    fun quota(context: Context, owner: String): PendingIntent = pending(context, Intent(context, NoticeActivity::class.java).setAction("$owner:quota")
        .putExtra("connection", owner).putExtra("quota", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    private fun pending(context: Context, intent: Intent) = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    fun intent(context: Context, owner: String?, session: String? = null): PendingIntent =
        pending(context, if (owner == null) Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) else noticeIntent(context, owner, session))
    fun newTask(context: Context, owner: String): PendingIntent = pending(context, newTaskIntent(context, owner))

    /** 任务进度。安卓 16 起会进状态栏和锁屏，三星放在 Now Bar */
    fun live(context: Context, owner: String, task: LiveTask): Notification {
        val state = if (task.asking) "等你处理" else task.step ?: "运行中"
        val base = NotificationCompat.Builder(context, LIVE).setSmallIcon(R.drawable.ic_notify).setOngoing(true).setOnlyAlertOnce(true).setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setContentIntent(intent(context, owner, task.sid)).setRequestPromotedOngoing(true)
            .setDeleteIntent(PendingIntent.getBroadcast(context, 0, Intent(context, LiveDismissed::class.java), PendingIntent.FLAG_IMMUTABLE))
        // 安卓 16 首版（三星 One UI 8.0 同版）只提升着色的通知，36.1 起反过来不许着色。取卡片底色，看上去不变
        if (Build.VERSION.SDK_INT == 36 && Build.VERSION.SDK_INT_FULL < Build.VERSION_CODES_FULL.BAKLAVA_1) base.setColorized(true).setColor(context.getColor(R.color.widget_bg))
        if (task.since != null) base.setWhen(task.since).setShowWhen(true).setUsesChronometer(true) else base.setShowWhen(false)
        // 状态栏上那几个字：有步数报步数，没有就让系统显示计时
        (if (task.asking) "等你处理" else if (task.total > 0) "${task.done}/${task.total}" else "运行中".takeIf { task.since == null })?.let(base::setShortCriticalText)
        // 手机设为锁屏隐藏内容时用这一版，不带会话标题和步骤
        val public = base.setContentTitle(if (task.asking) "有操作等你处理" else "任务运行中").build()
        base.setContentTitle(task.title).setContentText(if (task.more > 0) "$state · 另有 ${task.more} 个在跑" else state)
        if (task.total > 0) {
            if (Build.VERSION.SDK_INT >= 36) base.setStyle(NotificationCompat.ProgressStyle().setProgressSegments(List(task.total) { NotificationCompat.ProgressStyle.Segment(1) }).setProgress(task.done))
            else base.setProgress(task.total, task.done, false)
        }
        return base.setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(public).build()
    }

    private fun post(context: Context, owner: String, tag: String, channel: String, title: String, text: String, session: String?) {
        if (!allowed(context)) return
        val base = NotificationCompat.Builder(context, channel).setSmallIcon(R.drawable.ic_notify).setContentTitle(title).setAutoCancel(true).setOnlyAlertOnce(true).setContentIntent(intent(context, owner, session))
        // 手机设为锁屏隐藏内容时用这一版，只说有事要处理
        val public: Notification = base.build()
        @Suppress("MissingPermission")
        NotificationManagerCompat.from(context).notify(tag, 1, base.setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text)).setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(public).build())
    }

    fun ask(context: Context, owner: String, q: Question, session: String?) = post(
        context, owner, "$owner:q:${q.id}", ASK, if (q.sensitive || q.approvalDigest != null) "有操作等你确认" else "有问题等你回答",
        listOfNotNull(session, q.title.take(120).ifBlank { null }).joinToString("：").ifBlank { "打开查看" }, q.sessionId
    )

    fun done(context: Context, owner: String, id: String, session: String?, failed: Boolean) =
        post(context, owner, "$owner:s:$id", DONE, if (failed) "任务出错了" else "任务完成", session ?: "打开查看", id)

    fun cancel(context: Context, owner: String, question: String) = NotificationManagerCompat.from(context).cancel("$owner:q:$question", 1)

    fun read(context: Context, owner: String, sid: String) = NotificationManagerCompat.from(context).cancel("$owner:s:$sid", 1)

    fun clear(context: Context, kind: Reminder) {
        val channel = if (kind == Reminder.Ask) ASK else DONE
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.activeNotifications.filter { it.notification.channelId == channel }.forEach { manager.cancel(it.tag, it.id) }
    }

    fun clear(context: Context, owner: String) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.activeNotifications.filter { it.tag?.startsWith("$owner:") == true }.forEach { manager.cancel(it.tag, it.id) }
    }
}

class LiveDismissed : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = (context.applicationContext as InkstoneApp).model.hideLive()
}

// 没有导出：只有砚自己做的通知、小组件、快捷方式和磁贴能发起设备切换，别的应用不能注入会话。
class NoticeActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val owner = intent.getStringExtra("connection")
        if (owner != null && savedInstanceState == null) {
            val model = (application as InkstoneApp).model
            if (intent.getBooleanExtra("new", false)) model.openNew(owner) else if (intent.getBooleanExtra("quota", false)) model.openQuota(owner) else model.openFromNotice(owner, intent.getStringExtra("session"))
            startActivity(Intent(this, MainActivity::class.java))
        }
        finish()
    }
}

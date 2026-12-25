package com.yudatoux.yan.mobile

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.yudatoux.yan.mobile.core.Question

object Notifier {
    const val KEEP = "keep"
    private const val ASK = "ask"
    private const val DONE = "done"

    fun channels(context: Context) {
        context.getSystemService(NotificationManager::class.java).createNotificationChannels(listOf(
            NotificationChannel(ASK, "等你处理", NotificationManager.IMPORTANCE_HIGH).apply { description = "审批和提问" },
            NotificationChannel(DONE, "任务完成", NotificationManager.IMPORTANCE_DEFAULT),
            NotificationChannel(KEEP, "保持连接", NotificationManager.IMPORTANCE_MIN).apply { setShowBadge(false) }
        ))
    }

    fun allowed(context: Context) = Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun intent(context: Context, session: String?): PendingIntent = PendingIntent.getActivity(
        context, session.hashCode(), Intent(context, MainActivity::class.java).putExtra("session", session).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    private fun post(context: Context, tag: String, channel: String, title: String, text: String, session: String?) {
        if (!allowed(context)) return
        val base = NotificationCompat.Builder(context, channel).setSmallIcon(R.drawable.ic_notify).setContentTitle(title).setAutoCancel(true).setContentIntent(intent(context, session))
        // 锁屏上只说有事要处理；命令和问题的内容解锁后才显示
        val public: Notification = base.build()
        @Suppress("MissingPermission")
        NotificationManagerCompat.from(context).notify(tag, 1, base.setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text)).setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(public).build())
    }

    fun ask(context: Context, q: Question, session: String?) = post(
        context, "q:${q.id}", ASK, if (q.sensitive || q.approvalDigest != null) "有操作等你批准" else "有问题等你回答",
        listOfNotNull(session, q.title.take(120).ifBlank { null }).joinToString("：").ifBlank { "打开查看" }, q.sessionId
    )

    fun done(context: Context, id: String, session: String?, failed: Boolean) =
        post(context, "s:$id", DONE, if (failed) "任务出错了" else "任务完成", session ?: "打开查看", id)

    fun cancel(context: Context, question: String) = NotificationManagerCompat.from(context).cancel("q:$question", 1)

    fun clear(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.activeNotifications.filter { it.tag != null }.forEach { manager.cancel(it.tag, it.id) }
    }
}

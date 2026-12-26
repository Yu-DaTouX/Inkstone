package com.yudatoux.yan.mobile

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.yudatoux.yan.mobile.core.Link

/** 用户开了后台提醒才跑：让进程不被冻结，事件流一直连着。真正的连接在 AppModel 里 */
class KeepAliveService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        show()
        val model = (application as InkstoneApp).model
        if (!model.booting && !wanted(model)) stopSelf()
        return START_STICKY
    }

    override fun onDestroy() {
        running = null
        super.onDestroy()
    }

    private fun show() {
        val model = (application as InkstoneApp).model
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        // 有任务在跑时换成进度通知。用另一个编号，系统会收走原来那条；进程没了它也跟着消失，不会一直停在「运行中」
        val task = model.live
        val owner = model.connection?.id
        if (task != null && owner != null) return ServiceCompat.startForeground(this, 2, Notifier.live(this, owner, task), type)
        val name = model.connection?.computerName ?: "电脑"
        val note = NotificationCompat.Builder(this, Notifier.KEEP).setSmallIcon(R.drawable.ic_notify).setOngoing(true).setShowWhen(false)
            .setContentTitle(if (model.unauthorized) "配对已失效，请重新配对" else if (model.link == Link.Open) "已连接 $name" else "正在重连 $name")
            .setContentIntent(Notifier.intent(this, null)).build()
        ServiceCompat.startForeground(this, 1, note, type)
    }

    companion object {
        private var running: KeepAliveService? = null
        private fun wanted(model: AppModel) = model.keepAlive == true && model.connection != null

        fun sync(context: Context, model: AppModel) {
            val service = running
            when {
                !wanted(model) -> if (!model.booting) service?.stopSelf()
                service != null -> service.show()
                // 后台不许新起前台服务，等回到前台再起
                model.foreground -> ContextCompat.startForegroundService(context, Intent(context, KeepAliveService::class.java))
            }
        }
    }
}

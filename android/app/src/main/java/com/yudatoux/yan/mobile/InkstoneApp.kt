package com.yudatoux.yan.mobile

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import androidx.compose.runtime.snapshotFlow
import com.yudatoux.yan.mobile.core.Link
import com.yudatoux.yan.mobile.core.Tunnel
import androidx.compose.runtime.snapshots.Snapshot
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

class InkstoneApp : Application() {
    lateinit var model: AppModel
        private set

    override fun onCreate() {
        super.onCreate()
        val pins = getSharedPreferences("hybrid-hosts", MODE_PRIVATE)
        Tunnel.pinned = { pins.getBoolean(it, false) }
        Tunnel.pin = { host ->
            if (!pins.getBoolean(host, false)) check(pins.edit().putBoolean(host, true).commit()) { "未能保存电脑的混合加密状态" }
        }
        Notifier.channels(this)
        model = AppModel(this)
        // 状态变化的通知平时由界面驱动；进程是被小组件或系统叫起来时没有界面，不自己推，下面几处就收不到更新
        val due = AtomicBoolean()
        Snapshot.registerGlobalWriteObserver { if (due.compareAndSet(false, true)) model.scope.launch(Dispatchers.Main) { due.set(false); Snapshot.sendApplyNotifications() } }
        model.boot()
        model.scope.launch { snapshotFlow { model.live }.collect { if (!model.booting) KeepAliveService.sync(this@InkstoneApp, model) } }
        model.scope.launch { snapshotFlow { Widgets.look(this@InkstoneApp, model) }.collectLatest { delay(500); if (!model.booting) Widgets.render(this@InkstoneApp, model) } }
        // 连上时、每批任务跑完时额度才会明显变化
        model.scope.launch { snapshotFlow { model.link == Link.Open && model.liveIndex && model.runners.none { it.busy } }.collect { if (it && Widgets.showsQuota(this@InkstoneApp)) model.loadQuota() } }
        model.scope.launch { snapshotFlow { model.booting to Shortcuts.entries(model) }.collectLatest { (booting, next) -> delay(1_000); if (!booting) Shortcuts.show(this@InkstoneApp, next) } }
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) = model.onForeground(true)
            override fun onStop(owner: LifecycleOwner) = model.onForeground(false)
        })
        // Wi-Fi 和移动网络切换时旧连接不会马上报错，主动探活；首次回调只是告知当前网络
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            private var last: Network? = null
            override fun onAvailable(network: Network) {
                model.scope.launch {
                    if (last != null && last != network) model.onNetworkChanged()
                    last = network
                }
            }
        })
    }
}

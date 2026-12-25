package com.yudatoux.yan.mobile

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.launch

class InkstoneApp : Application() {
    lateinit var model: AppModel
        private set

    override fun onCreate() {
        super.onCreate()
        Notifier.channels(this)
        model = AppModel(this)
        model.boot()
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

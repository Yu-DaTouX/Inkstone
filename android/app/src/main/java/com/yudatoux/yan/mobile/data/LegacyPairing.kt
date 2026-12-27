package com.yudatoux.yan.mobile.data

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.WebView
import android.webkit.WebViewClient
import com.yudatoux.yan.mobile.core.AppJson
import com.yudatoux.yan.mobile.core.Connection
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File

/**
 * 0.20 及以前的安卓版是网页套壳，配对存在 WebView 的 localStorage（来源 http://localhost）。
 * 覆盖安装后读出来存进加密文件，再把 WebView 数据整个删掉，免得明文令牌继续留在磁盘上。
 */
object LegacyPairing {
    class Found(val connections: List<Connection>, val activeId: String?, val theme: String?)

    private fun dir(context: Context) = File(context.dataDir, "app_webview")

    fun needed(context: Context, store: Store): Boolean {
        // WebView 用过之后本进程里删不干净，留到下次启动、还没碰 WebView 时再删
        if (store.legacyStep == 1) { dir(context).deleteRecursively(); store.legacyStep = 2 }
        if (store.legacyStep == 0 && !dir(context).exists()) store.legacyStep = 2
        return store.legacyStep == 0
    }

    internal fun decode(result: String): Found? = try {
        val (raw, active, theme) = AppJson.decodeFromString<List<String?>>(result).also { require(it.size == 3) }
        Found(raw?.let { AppJson.decodeFromString<List<Connection>>(it) }.orEmpty(), active, theme)
    } catch (_: IllegalArgumentException) {
        null
    }

    @SuppressLint("SetJavaScriptEnabled")
    suspend fun read(context: Context): Found? = withContext(Dispatchers.Main) {
        val loaded = CompletableDeferred<Unit>()
        val web = WebView(context)
        try {
            web.settings.javaScriptEnabled = true
            web.settings.domStorageEnabled = true
            web.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) { loaded.complete(Unit) }
            }
            web.loadDataWithBaseURL("http://localhost/", "<html></html>", "text/html", "utf-8", null)
            withTimeoutOrNull(8_000) {
                loaded.await()
                val answer = CompletableDeferred<String>()
                web.evaluateJavascript("['connections.v1','activeId.v1','theme'].map(k=>localStorage.getItem('inkstone.remote.'+k))") { answer.complete(it) }
                decode(answer.await())
            }
        } finally {
            web.destroy()
        }
    }
}

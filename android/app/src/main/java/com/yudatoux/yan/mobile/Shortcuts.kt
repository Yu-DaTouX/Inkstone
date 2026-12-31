package com.yudatoux.yan.mobile

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.core.content.IntentCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.yudatoux.yan.mobile.core.runningIds
import com.yudatoux.yan.mobile.core.sharedText
import com.yudatoux.yan.mobile.ui.MAX_IMAGES
import com.yudatoux.yan.mobile.ui.shrink
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** 长按桌面图标：新任务和最近的会话 */
object Shortcuts {
    data class Entry(val sid: String?, val label: String)

    fun entries(model: AppModel): Pair<String, List<Entry>>? {
        val owner = model.connection?.id?.takeIf { !model.booting && !model.unauthorized } ?: return null
        return owner to listOf(Entry(null, "新任务")) + model.sessions.filter { it.archivedAt == null }.sortedByDescending { it.at }.take(3).map { Entry(it.id, it.label.take(40)) }
    }

    fun show(context: Context, next: Pair<String, List<Entry>>?) {
        if (next == null) return ShortcutManagerCompat.removeAllDynamicShortcuts(context)
        val (owner, list) = next
        // 后台更新次数有限额，超了返回 false，下次回到前台再更新
        ShortcutManagerCompat.setDynamicShortcuts(context, list.mapIndexed { i, e ->
            ShortcutInfoCompat.Builder(context, e.sid?.let { "$owner:$it" } ?: "new").setShortLabel(e.label).setRank(i)
                .setIcon(IconCompat.createWithResource(context, if (e.sid == null) R.drawable.ic_shortcut_new else R.drawable.ic_shortcut_chat))
                .setIntent(if (e.sid == null) Notifier.newTaskIntent(context, owner) else Notifier.noticeIntent(context, owner, e.sid)).build()
        })
    }
}

/** 快捷设置里的「新任务」 */
class NewTaskTile : TileService() {
    private val model get() = (application as InkstoneApp).model

    override fun onStartListening() {
        val tile = qsTile ?: return
        tile.state = if (model.connection == null) Tile.STATE_UNAVAILABLE else Tile.STATE_INACTIVE
        val busy = if (model.live == null) 0 else runningIds(model.runners).size
        if (Build.VERSION.SDK_INT >= 29) tile.subtitle = if (busy > 0) "$busy 个在跑" else null
        tile.updateTile()
    }

    @SuppressLint("StartActivityAndCollapseDeprecated")
    override fun onClick() {
        val owner = model.connection?.id ?: return
        unlockAndRun {
            if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(Notifier.newTask(this, owner))
            else @Suppress("DEPRECATION") startActivityAndCollapse(Notifier.newTaskIntent(this, owner))
        }
    }
}

/** 别的应用分享过来的文字和图片，或选中文字后点「交给砚」。只放进新任务的草稿，发不发由用户决定 */
class ShareActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return finish()
        val model = (application as InkstoneApp).model
        val owner = model.connection?.id
        val shared = if (intent.action == Intent.ACTION_SEND_MULTIPLE) IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        else listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        // file:// 会以砚自己的身份去读，能指到私有目录；只认对方授权过的 content://
        val uris = shared.filter { it.scheme == "content" }
        val text = if (intent.action == Intent.ACTION_PROCESS_TEXT) sharedText(null, intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString())
        else sharedText(intent.getStringExtra(Intent.EXTRA_SUBJECT).takeIf { shared.isEmpty() }, intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        // 读图的授权跟着这个页面走，读完才能关
        model.scope.launch {
            try {
                val images = withContext(Dispatchers.IO) { uris.take(MAX_IMAGES).map { shrink(this@ShareActivity, it) } }
                if (owner != null && model.connection?.id != owner) return@launch
                model.receiveShared(owner, text, images.filterNotNull())
                if (images.any { it == null } || uris.size < shared.size) model.error = "有图片读不出来，已跳过"
                else if (uris.size > MAX_IMAGES) model.error = "一次最多发 $MAX_IMAGES 张图片"
            } finally { finish() }
        }
    }
}

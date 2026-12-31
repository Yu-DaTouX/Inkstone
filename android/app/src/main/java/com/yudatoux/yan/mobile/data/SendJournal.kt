package com.yudatoux.yan.mobile.data

import com.yudatoux.yan.mobile.core.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal class RecoveredSend(val item: SendIntent, val state: String, private val discard: suspend () -> Unit) {
    suspend fun saveRejected(save: suspend () -> Boolean) {
        if (state == "rejected" && save()) discard()
    }
}

internal suspend fun recoverReceipt(item: SendIntent, state: String, discard: suspend () -> Unit): RecoveredSend {
    if (state == "accepted") discard()
    return RecoveredSend(item, state, discard)
}

internal class SendJournal(private val store: Store) {
    private suspend fun entries(c: RemoteClient, change: (List<SendIntent>) -> List<SendIntent> = { it }) =
        store.local(c.connection.id) {
            val old = read("outbox", "")?.let { AppJson.decodeFromString<List<SendIntent>>(it) }.orEmpty()
            val now = System.currentTimeMillis()
            val next = change(old.filter { it.fresh(now) })
            if (next != old) {
                if (next.isEmpty()) remove("outbox", "") else write("outbox", "", AppJson.encodeToString(next), 1)
            }
            next
        }

    private suspend fun remove(c: RemoteClient, key: String) {
        entries(c) { list -> list.filterNot { it.key == key } }
    }

    suspend fun discard(c: RemoteClient, key: String) = remove(c, key)

    // 仅查回执，切换会话、回前台和进程重启都不会提交写请求。
    suspend fun recover(c: RemoteClient, sid: String): RecoveredSend? {
        val item = entries(c).firstOrNull { it.sid == sid } ?: return null
        val state = try { c.receipt(item) } catch (_: RemoteException) { "unknown" }
        if (entries(c).firstOrNull { it.sid == sid }?.key != item.key) return null
        return recoverReceipt(item, state) { remove(c, item.key) }
    }

    suspend fun send(c: RemoteClient, sid: String, text: String, images: List<ImageInput>, mode: String?, task: String?, onUncertain: (SendIntent) -> Unit) {
        val next = withContext(Dispatchers.Default) {
            SendIntent(sid, text, attachmentDigest(images), mode, task, newKey(), System.currentTimeMillis())
        }
        val old = entries(c).firstOrNull { it.sameMessage(next) }
        val item = if (old == null) next else old.retry(c.receipt(old), next) ?: return remove(c, old.key)
        entries(c) { list ->
            val rest = list.filterNot { it.key == old?.key }
            check(rest.size < 32) { "待确认的消息过多，请先核对会话" }
            listOf(item) + rest
        }
        try {
            c.send(sid, text, images, mode, task, item.key)
        } catch (e: RemoteException) {
            if (e.status in 400..499 && e.code != "send_uncertain") remove(c, item.key)
            else onUncertain(item)
            throw e
        }
        remove(c, item.key)
    }
}

package com.yudatoux.yan.mobile.core

/**
 * 与电脑端 src/shared/thread-ledger.ts 逐条对齐的消息状态对账账本：
 * - sendKeyOf: 乐观消息与正式消息共享发送锚点，防止列表重排闪烁
 * - reconcileSnapshot: 晚于 requestedAt 的实时写入绝不被慢快照冲掉；墓碑阻止陈旧快照复活
 */
fun sendKeyOf(message: Message): String {
    val client = message.clientId?.trim()
    return if (!client.isNullOrEmpty()) "c:$client" else message.id
}

fun isTurnCompletionEvent(reason: String?): Boolean = reason != "reset" && reason != "sync"

fun isAllowedArtifactSubresourceUrl(rawUrl: String): Boolean {
    val trimmed = rawUrl.trim()
    if (trimmed.isEmpty()) return false
    val lower = trimmed.lowercase()
    if (lower == "about:blank") return true
    if (lower.startsWith("data:")) {
        return !lower.startsWith("data:text/html") && !lower.startsWith("data:application/xhtml")
    }
    return false
}

data class ReconcileResult(
    val messages: List<Message>,
    val protectedIds: List<String>,
    val blockedRemovals: Int
)

private fun messageContentWeight(m: Message): Int {
    var weight = (m.text?.length ?: 0) + (m.thinking?.length ?: 0)
    m.toolCalls?.forEach { call ->
        weight += (call.output?.length ?: 0) + (call.images?.size ?: 0)
    }
    weight += m.images?.size ?: 0
    return weight
}

private fun mergeSingle(snapshot: Message, live: Message, liveIsNewer: Boolean): Message {
    val clientId = snapshot.clientId ?: live.clientId
    if (!snapshot.entryId.isNullOrEmpty() && !live.entryId.isNullOrEmpty() && snapshot.entryId != live.entryId) {
        return if (snapshot.clientId == clientId) snapshot else snapshot.copy(clientId = clientId)
    }
    val keepLive = liveIsNewer && messageContentWeight(live) >= messageContentWeight(snapshot)
    val chosen = if (keepLive || messageContentWeight(live) > messageContentWeight(snapshot)) live else snapshot
    val entryId = chosen.entryId ?: snapshot.entryId
    return if (chosen.id == snapshot.id && chosen.clientId == clientId && chosen.entryId == entryId) chosen
    else chosen.copy(id = snapshot.id, clientId = clientId, entryId = entryId)
}

class ThreadLedger {
    private var clock = 0L
    private val liveWrites = HashMap<String, Long>()
    private val tombstones = HashSet<String>()

    fun tick(): Long {
        clock += 1
        return clock
    }

    fun now(): Long = clock

    fun reset() {
        liveWrites.clear()
        tombstones.clear()
    }

    fun markLiveWrite(messageId: String, at: Long? = null): Long {
        val id = messageId.trim()
        if (id.isEmpty()) return clock
        val stamp = if (at != null) maxOf(clock, at) else tick()
        if (stamp > clock) clock = stamp
        val prev = liveWrites[id] ?: 0L
        if (stamp > prev) liveWrites[id] = stamp
        tombstones.remove(id)
        return stamp
    }

    fun markTombstone(messageId: String) {
        val id = messageId.trim()
        if (id.isEmpty()) return
        tombstones.add(id)
        liveWrites.remove(id)
    }

    fun isTombstoned(messageId: String): Boolean = tombstones.contains(messageId)

    fun lastLiveWrite(messageId: String): Long = liveWrites[messageId] ?: 0L

    fun reconcileSnapshot(previous: List<Message>, snapshot: List<Message>, requestedAt: Long): ReconcileResult {
        val prevById = HashMap<String, Message>(previous.size)
        val prevByClient = HashMap<String, Message>()
        for (item in previous) {
            prevById[item.id] = item
            item.clientId?.let { prevByClient[it] = item }
        }

        val matchedPrevIds = HashSet<String>()
        val merged = ArrayList<Message>(maxOf(previous.size, snapshot.size))
        val protectedIds = ArrayList<String>()

        for (incoming in snapshot) {
            if (tombstones.contains(incoming.id)) continue
            val live = prevById[incoming.id] ?: incoming.clientId?.let { prevByClient[it] }
            if (live == null) {
                merged.add(incoming)
                continue
            }
            matchedPrevIds.add(live.id)
            val writeAt = maxOf(lastLiveWrite(incoming.id), lastLiveWrite(live.id))
            val liveIsNewer = writeAt > requestedAt
            if (liveIsNewer) protectedIds.add(incoming.id)
            merged.add(mergeSingle(incoming, live, liveIsNewer))
        }

        var blockedRemovals = 0
        val seen = merged.mapTo(HashSet()) { it.id }
        for (live in previous) {
            if (matchedPrevIds.contains(live.id) || seen.contains(live.id)) continue
            if (tombstones.contains(live.id)) continue
            if (lastLiveWrite(live.id) > requestedAt) {
                merged.add(live)
                seen.add(live.id)
                protectedIds.add(live.id)
                blockedRemovals += 1
            }
        }

        return ReconcileResult(merged, protectedIds, blockedRemovals)
    }
}

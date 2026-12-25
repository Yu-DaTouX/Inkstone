package com.yudatoux.yan.mobile.core

import kotlinx.serialization.Serializable
import java.security.MessageDigest

@Serializable
internal data class SendIntent(
    val sid: String, val text: String, val attachments: String?, val mode: String?, val task: String?,
    val key: String, val at: Long
) {
    fun fresh(now: Long) = now - at in 0 until 86_400_000L
    fun sameMessage(other: SendIntent) = sid == other.sid && text == other.text && attachments == other.attachments

    fun retry(state: String, next: SendIntent): SendIntent? = when {
        state == "accepted" -> null
        state == "rejected" -> next
        state != "missing" && state != "legacy" -> throw RemoteException(409, "上次发送结果尚未确认，请先核对会话，未重复发送")
        mode != next.mode || task != next.task -> throw RemoteException(409, "目标任务或发送模式已变化，请核对上次发送结果后修改草稿")
        else -> this
    }
}

internal fun attachmentDigest(images: List<ImageInput>): String? {
    if (images.isEmpty()) return null
    val hash = MessageDigest.getInstance("SHA-256")
    for (image in images) {
        hash.update(image.mimeType.toByteArray()); hash.update(0)
        hash.update(image.data.toByteArray()); hash.update(0)
    }
    return hash.digest().b64u()
}

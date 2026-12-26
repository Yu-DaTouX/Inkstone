package com.yudatoux.yan.mobile.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.Draft
import com.yudatoux.yan.mobile.core.ImageInput
import com.yudatoux.yan.mobile.core.Model
import com.yudatoux.yan.mobile.core.QueueItem
import com.yudatoux.yan.mobile.core.b64
import com.yudatoux.yan.mobile.core.fromB64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

private const val MAX_IMAGES = 4

internal class ImageDestination {
    private var pending: String? = null
    fun begin(key: String) { pending = key }
    fun take(current: String): String? {
        val key = pending ?: return null
        pending = null
        return key.takeIf { it.substringBefore('|') == current.substringBefore('|') }
    }
}

/** 缩到长边 1600 再转 JPEG；手机原图直接走加密隧道太慢 */
private fun shrink(context: Context, uri: Uri): ImageInput? = runCatching {
    val bitmap = if (Build.VERSION.SDK_INT >= 28) ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val scale = 1600f / maxOf(info.size.width, info.size.height)
        if (scale < 1) decoder.setTargetSize((info.size.width * scale).toInt().coerceAtLeast(1), (info.size.height * scale).toInt().coerceAtLeast(1))
    } else @Suppress("DEPRECATION") MediaStore.Images.Media.getBitmap(context.contentResolver, uri).let { b ->
        val scale = 1600f / maxOf(b.width, b.height)
        if (scale < 1) Bitmap.createScaledBitmap(b, (b.width * scale).toInt().coerceAtLeast(1), (b.height * scale).toInt().coerceAtLeast(1), true) else b
    }
    val out = ByteArrayOutputStream()
    val alpha = bitmap.hasAlpha()
    bitmap.compress(if (alpha) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG, 86, out)
    ImageInput(if (alpha) "image/png" else "image/jpeg", out.toByteArray().b64())
}.getOrNull()

@Composable
fun Composer(model: AppModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val key = model.draftKey()
    val draft = model.drafts[key] ?: Draft()
    val answer = model.answerTarget
    val running = model.running
    var mode by remember { mutableStateOf("steer") }
    var picker by remember { mutableStateOf(false) }
    var effort by remember { mutableStateOf(false) }
    var converting by remember { mutableStateOf(false) }
    val destination = remember(model.client, model.unauthorized) { ImageDestination() }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MAX_IMAGES)) { uris ->
        val source = model.client ?: return@rememberLauncherForActivityResult
        val target = destination.take(model.draftKey()) ?: return@rememberLauncherForActivityResult
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        converting = true
        scope.launch {
            val made = withContext(Dispatchers.IO) { uris.map { shrink(context, it) } }
            converting = false
            if (model.client !== source || model.unauthorized) return@launch
            if (made.any { it == null }) model.error = "有图片读不出来，已跳过"
            val now = model.drafts[target] ?: Draft()
            if (now.images.size + made.size > MAX_IMAGES) model.error = "一次最多发 $MAX_IMAGES 张图片"
            model.drafts[target] = now.copy(images = (now.images + made.filterNotNull()).take(MAX_IMAGES))
        }
    }
    val info = model.models
    val current = info.current ?: model.sessionState?.model
    val shape = R.box

    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
        if (draft.unconfirmed != null && !draft.sending) Row(verticalAlignment = Alignment.CenterVertically) {
            Note(if (draft.needsImage && draft.images.isEmpty()) "上次发送未确认，请核对会话并重新添加图片" else "上次发送未确认，请先核对会话", Modifier.weight(1f))
            Btn("清空草稿") { model.clearRecovered() }
        }
        val queue = model.queue?.items
        queue?.steering?.forEach { QueueRow(model, it, false) }
        queue?.followUp?.forEach { QueueRow(model, it, true) }
        Column(Modifier.fillMaxWidth().clip(shape).background(c.surface).border(1.dp, c.line2, shape)) {
            if (draft.images.isNotEmpty() || converting) Row(Modifier.horizontalScroll(rememberScrollState()).padding(start = 12.dp, top = 12.dp, end = 12.dp), Arrangement.spacedBy(8.dp)) {
                draft.images.forEach { img ->
                    Box {
                        val bitmap = remember(img) { decodeImage(img.data.fromB64(), 256) }
                        if (bitmap != null) Image(bitmap, null, Modifier.size(64.dp).clip(R.ctl), contentScale = ContentScale.Crop)
                        Box(Modifier.align(Alignment.TopEnd).size(28.dp).clickable(enabled = !draft.sending) { model.drafts[key] = draft.copy(images = draft.images - img) }, Alignment.Center) {
                            Box(Modifier.size(20.dp).clip(CircleShape).background(Color(0xB3000000)), Alignment.Center) { Ic(Icons.Close, 12.dp, Color.White, "移除图片") }
                        }
                    }
                }
                if (converting) Box(Modifier.size(64.dp), Alignment.Center) { Spinner() }
            }
            Box(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 13.dp, bottom = 4.dp)) {
                Plain(
                    draft.text, { model.drafts[key] = draft.copy(text = it) }, answer?.let { it.placeholder?.ifBlank { null } ?: "回答上面的问题" } ?: if (running) (if (mode == "steer") "插话，读到后接着做" else "排队，本轮结束后发送") else "问点什么",
                    Modifier.heightIn(max = 160.dp), T.body, singleLine = false
                )
            }
            Row(Modifier.padding(start = 4.dp, end = 8.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                if (answer == null) {
                    IconBtn(Icons.Image, "添加图片", !draft.sending && draft.images.size < MAX_IMAGES) { destination.begin(key); pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
                    Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                        if (running && draft.text.isNotEmpty()) Segmented(listOf("steer" to "插话", "followUp" to "排队"), mode, Modifier.width(132.dp)) { mode = it }
                        else if (model.sessionId != null) {
                            Chip(current?.label ?: "模型", info.models.isNotEmpty() && !model.changing) { picker = true }
                            info.thinking?.takeIf { it.levels.size > 1 }?.let { Chip(levelName(it.level), !model.changing) { effort = true } }
                        }
                    }
                } else Spacer(Modifier.weight(1f))
                val blank = draft.text.isBlank() && draft.images.isEmpty()
                val empty = blank || model.cached || model.unauthorized || (draft.needsImage && draft.images.isEmpty())
                val stop = running && blank && answer == null && !model.cached && !model.unauthorized
                Box(
                    Modifier.size(48.dp).clip(CircleShape).clickable(enabled = stop || (!empty && !draft.sending && !converting)) { if (stop) model.abort() else model.send(if (running) mode else null) }, Alignment.Center
                ) {
                    Box(Modifier.size(38.dp).clip(CircleShape).background(if (stop) c.stop else if (empty) c.muted else c.accent), Alignment.Center) {
                        if (draft.sending) Spinner(16.dp, c.onAccent) else if (stop) Box(Modifier.size(13.dp).clip(RoundedCornerShape(3.dp)).background(Color.White).semantics { contentDescription = "停止" }) else Ic(Icons.Send, 19.dp, if (empty) c.fg3 else c.onAccent, "发送")
                    }
                }
            }
        }
    }
    if (picker) ModelSheet(model, current) { picker = false }
    if (effort) Sheet("思考强度", { effort = false }) {
        info.thinking?.levels.orEmpty().forEach { level ->
            Row2(levelName(level), trailing = { if (level == info.thinking?.level) Ic(Icons.Check, 18.dp, c.accentText) }) { effort = false; if (level != info.thinking?.level) model.change { cl, sid -> cl.setThinking(sid, level) } }
        }
        val speed = info.speed
        if (speed != null && current != null) {
            Note("速度", Modifier.padding(start = 14.dp, top = 12.dp, bottom = 6.dp))
            Segmented(listOfNotNull("standard" to "标准", "fast" to "快速", ("ultrafast" to "极速").takeIf { speed.ultrafastSupported }), speed.value, Modifier.padding(horizontal = 12.dp), !model.changing) { value -> model.change { cl, sid -> cl.setSpeed(sid, current, value) } }
        }
    }
}

private fun levelName(level: String) = when (level) { "" -> "思考"; "off" -> "不思考"; "xhigh" -> "XHigh"; else -> level.replaceFirstChar(Char::uppercase) }

@Composable
private fun Chip(text: String, enabled: Boolean, onClick: () -> Unit) = Row(
    Modifier.clip(R.ctl).clickable(enabled = enabled, onClick = onClick).height(44.dp).padding(horizontal = 9.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically
) { Text(text, Modifier.widthIn(max = 170.dp), c.fg2.copy(alpha = if (enabled) 1f else .5f), style = T.small, maxLines = 1, overflow = TextOverflow.Ellipsis); Ic(Icons.Down, 12.dp, c.fg3) }

@Composable
private fun QueueRow(model: AppModel, item: QueueItem, later: Boolean) = Row(Modifier.fillMaxWidth().padding(bottom = 6.dp).clip(R.ctl).background(c.muted).padding(start = 14.dp), verticalAlignment = Alignment.CenterVertically) {
    Text(if (later) "排队" else "插话", color = c.accentText, style = T.tiny)
    Text(item.text, Modifier.weight(1f).padding(horizontal = 10.dp), c.fg2, style = T.small, maxLines = 1, overflow = TextOverflow.Ellipsis)
    if (item.digest != null) { if (later) IconBtn(Icons.Send, "改成插话", size = 16.dp) { model.queueOp("steer", item) }; IconBtn(Icons.Close, "撤回", size = 16.dp) { model.queueOp("remove", item) } } else Spacer(Modifier.height(44.dp))
}

@Composable
private fun ModelSheet(model: AppModel, current: Model?, onClose: () -> Unit) {
    var query by remember { mutableStateOf("") }
    val info = model.models
    val stars = remember(info.favorites) { info.favorites.map { "${it.provider}/${it.id}" }.toSet() }
    val shown = info.models.filter { query.isBlank() || it.label.contains(query.trim(), true) || it.key.contains(query.trim(), true) }
    val order = info.providerOrder.withIndex().associate { it.value to it.index }
    val groups = listOf("收藏" to shown.filter { it.key in stars }) + shown.filter { it.key !in stars }.groupBy { it.provider }.toList().sortedBy { order[it.first] ?: Int.MAX_VALUE }
    Sheet("选择模型", onClose, scroll = false) {
        Row(Modifier.padding(horizontal = 8.dp).clip(R.ctl).background(c.muted).height(44.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Ic(Icons.Search, 17.dp, c.fg3)
            Box(Modifier.weight(1f).padding(start = 10.dp)) {
                Plain(query, { query = it }, "搜索模型")
            }
        }
        LazyColumn(Modifier.fillMaxWidth().weight(1f, false)) {
            groups.forEach { (name, list) ->
                if (list.isNotEmpty()) item(key = "g:$name") { Note(name, Modifier.padding(start = 14.dp, top = 14.dp, bottom = 2.dp)) }
                items(list, key = { it.key }) { m ->
                    Row2(m.label, listOfNotNull(m.provider.takeIf { name == "收藏" }, m.contextWindow?.let { "${count(it)} 上下文" }, "支持推理".takeIf { m.reasoning }).joinToString(" · "), trailing = { if (m.key == current?.key) Ic(Icons.Check, 18.dp, c.accentText) }) {
                        onClose(); if (m.key != current?.key) model.change { cl, sid -> cl.setModel(sid, m) }
                    }
                }
            }
            if (shown.isEmpty()) item { Note("没有匹配的模型", Modifier.padding(24.dp)) }
        }
    }
}

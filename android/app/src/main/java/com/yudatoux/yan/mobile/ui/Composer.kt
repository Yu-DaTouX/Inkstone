package com.yudatoux.yan.mobile.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.MediaStore
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.Draft
import com.yudatoux.yan.mobile.core.AccountBadge
import com.yudatoux.yan.mobile.core.ImageInput
import com.yudatoux.yan.mobile.core.QueueItem
import com.yudatoux.yan.mobile.core.b64
import com.yudatoux.yan.mobile.core.fromB64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

const val MAX_IMAGES = 4

/** 选图回来时放进哪份草稿：发起时那份；期间换了电脑就不放 */
internal fun imageTarget(started: String?, current: String): String? = started?.takeIf { it.substringBefore('|') == current.substringBefore('|') }

/** 缩到长边 1600 再转 JPEG；手机原图直接走加密隧道太慢 */
fun shrink(context: Context, uri: Uri): ImageInput? = runCatching {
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

/**
 * 外接键盘按回车发送，Shift+回车换行；屏幕键盘的回车没有真实的设备号，还是换行。
 * 输入法会先收走实体回车再自己插入换行，也可能拿它选词。所以先在它之前记下按过，等它真的多给一个换行时才当作发送。
 */
private class HardEnter {
    private var at = 0L
    val fresh get() = SystemClock.uptimeMillis() - at < 500
    fun note(e: KeyEvent): Boolean {
        if (e.type == KeyEventType.KeyDown && isEnter(e)) at = if (e.isShiftPressed || e.isAltPressed || e.nativeKeyEvent.deviceId <= 0) 0 else SystemClock.uptimeMillis()
        return false
    }
    fun isEnter(e: KeyEvent) = e.key == Key.Enter || e.key == Key.NumPadEnter
}

internal fun addsNewline(old: String, new: String): Boolean {
    if (new.length != old.length + 1) return false
    val at = old.commonPrefixWith(new).length
    // 光标在换行前时，共同前缀会越过插入点，所以比较去掉一个换行后的结果
    return listOf(at, at - 1).any { it in new.indices && new[it] == '\n' && new.removeRange(it, it + 1) == old }
}

/** 闲着时是一行胶囊；点进去或有内容才展开成两行，露出模型等选项。fresh 是新任务页：一直展开，左下角放 tools；asked 是用户自己点进来的，才弹键盘 */
@Composable
fun Composer(model: AppModel, fresh: Boolean = false, asked: Boolean = false, tools: @Composable RowScope.() -> Unit = {}) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val key = model.draftKey()
    val draft = model.drafts[key] ?: Draft()
    val answer = model.answerTarget
    val running = model.running && !fresh
    var mode by remember { mutableStateOf("steer") }
    var picker by remember(key) { mutableStateOf(false) }
    var levels by remember(key) { mutableStateOf(false) }
    var converting by remember { mutableStateOf(false) }
    var focused by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    val hard = remember { HardEnter() }
    val send = { model.send(if (running) mode else null) }
    val haptic = LocalHapticFeedback.current
    // 选图时系统可能回收本应用，存下来才找得回
    var picking by rememberSaveable { mutableStateOf<String?>(null) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MAX_IMAGES)) { uris ->
        val target = imageTarget(picking, model.draftKey())
        picking = null
        val source = model.client
        if (uris.isEmpty() || target == null || source == null) return@rememberLauncherForActivityResult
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
    val blank = draft.text.isBlank() && draft.images.isEmpty()
    val open = fresh || focused || !blank || converting
    val idle = answer == null && !running && !converting && draft == Draft()
    val hint = if (idle) model.hint else null
    val fill = { text: String -> model.drafts[key] = (model.drafts[key] ?: Draft()).copy(text = text); focus.requestFocus() }
    // 等页面滑到位再弹键盘，两个动画叠在一起会卡
    if (asked) LaunchedEffect(Unit) { delay(320); focus.requestFocus() }

    val add = @Composable { if (answer == null) IconBtn(Icons.Plus, "添加图片", !draft.sending && draft.images.size < MAX_IMAGES) { picking = key; pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) } }
    val go = @Composable {
        val empty = blank || model.cached || model.unauthorized || (draft.needsImage && draft.images.isEmpty())
        val stop = running && blank && answer == null && !model.cached && !model.unauthorized
        val dim = empty && !stop
        val cover by animateFloatAsState(if (stop) 1f else 0f, Motion.mid(), label = "stop")
        val touch = remember { MutableInteractionSource() }
        Box(
            Modifier.size(48.dp).clickable(touch, null, enabled = stop || hint != null || (!empty && !draft.sending && !converting), role = Role.Button) { if (hint != null) { fill(hint); return@clickable }; haptic.performHapticFeedback(HapticFeedbackType.Confirm); if (stop) model.abort() else model.send(if (running) mode else null) }.semantics { contentDescription = if (hint != null) "填入建议：$hint" else if (stop) "停止" else "发送" }, Alignment.Center
        ) {
            Box(Modifier.size(38.dp).clip(R.pill).background(if (dim) c.muted else c.accent), Alignment.Center) {
                if (draft.sending) Spinner(16.dp, if (dim) c.fg3 else c.onAccent) else if (hint != null) Ic(Icons.Fill, 19.dp, c.fg) else Ic(Icons.Send, 19.dp, if (dim) c.fg3 else c.onAccent)
                // 停止是整面盖上来的，底下一直是能发送的样子：分开换颜色和图标，中间会闪过红底箭头或灰块
                Box(Modifier.fillMaxSize().graphicsLayer { alpha = cover }.background(c.stop), Alignment.Center) { Box(Modifier.size(13.dp).clip(R.sm).background(Color.White)) }
                Box(Modifier.fillMaxSize().indication(touch, ripple()))
            }
        }
    }

    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = bottomGap())) {
        if (!fresh) model.session?.let { session ->
            session.quotaResume?.let { wait ->
                Row(Modifier.fillMaxWidth().padding(bottom = 8.dp).clip(R.pill).background(c.muted).solid().padding(start = 16.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    val time = wait.resetAt?.let { java.text.SimpleDateFormat("HH:mm", java.util.Locale.CHINA).format(java.util.Date(it)) }
                    Note("额度用尽 · " + (time?.let { "$it 自动续跑" } ?: "恢复后自动续跑"), Modifier.weight(1f))
                    Btn("取消自动续跑", enabled = !model.cached && !model.unauthorized) { model.cancelQuotaResume(session.id, wait.armedAt) }
                }
            }
        }
        if (draft.unconfirmed != null && !draft.sending) Row(Modifier.padding(bottom = 8.dp).clip(R.pill).background(c.muted).solid().padding(start = 16.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Note(if (draft.needsImage && draft.images.isEmpty()) "上次发送未确认，请核对会话并重新添加图片" else "上次发送未确认，请先核对会话", Modifier.weight(1f))
            Btn("清空草稿") { model.clearRecovered() }
        }
        val queue = model.queue?.items
        queue?.steering?.forEach { QueueRow(model, it, false) }
        queue?.followUp?.forEach { QueueRow(model, it, true) }
        val pair = if (idle) model.pair else null
        // 收起的动画里还要画着刚才那两个
        val kept = remember { arrayOf(pair) }.also { if (pair != null) it[0] = pair }[0]
        AnimatedVisibility(pair != null, enter = expandVertically(Motion.mid()) + fadeIn(Motion.mid()), exit = shrinkVertically(Motion.mid()) + fadeOut(Motion.mid())) {
            if (kept != null) Box(Modifier.padding(bottom = 8.dp)) { SuggestedReplies(kept, inkColor(model.suggestionInk), !model.changing, { haptic.performHapticFeedback(HapticFeedbackType.Confirm); model.replyWith(it) }) { if (idle) fill(it) } }
        }
        Column(Modifier.fillMaxWidth().glass(R.pill, c.surface, c.bg, c.dark).border(1.dp, c.line2, R.pill).animateContentSize(Motion.mid())) {
            if (draft.images.isNotEmpty() || converting) Row(Modifier.horizontalScroll(rememberScrollState()).padding(start = 14.dp, top = 14.dp, end = 14.dp), Arrangement.spacedBy(8.dp)) {
                draft.images.forEach { img ->
                    Box {
                        val bitmap = remember(img) { decodeImage(img.data.fromB64(), 256) }
                        if (bitmap != null) Image(bitmap, null, Modifier.size(64.dp).clip(R.ctl), contentScale = ContentScale.Crop)
                        Box(Modifier.align(Alignment.TopEnd).size(28.dp).clip(R.ctl).clickable(enabled = !draft.sending) { model.drafts[key] = draft.copy(images = draft.images - img) }, Alignment.Center) {
                            Box(Modifier.size(20.dp).clip(CircleShape).background(Color(0xB3000000)), Alignment.Center) { Ic(Icons.Close, 12.dp, Color.White, "移除图片") }
                        }
                    }
                }
                if (converting) Box(Modifier.size(64.dp), Alignment.Center) { Spinner() }
            }
            Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = if (open || answer != null) 18.dp else 4.dp, end = if (open) 18.dp else 2.dp), verticalAlignment = Alignment.CenterVertically) {
                if (!open) add()
                Box(Modifier.weight(1f).padding(top = if (open) 14.dp else 12.dp, bottom = if (open) 4.dp else 14.dp)) {
                    Plain(
                        draft.text, { if (hard.fresh && addsNewline(draft.text, it)) send() else model.drafts[key] = draft.copy(text = it) },
                        answer?.let { it.placeholder?.ifBlank { null } ?: "回答上面的问题" } ?: if (fresh) "交代一件事" else if (running) (if (mode == "steer") "插话，读到后接着做" else "排队，本轮结束后发送") else hint ?: "接着说",
                        Modifier.heightIn(max = 160.dp).focusRequester(focus).onFocusChanged { focused = it.isFocused }
                            .onInterceptKeyBeforeSoftKeyboard(hard::note).onPreviewKeyEvent { e -> (hard.isEnter(e) && hard.fresh).also { if (it && e.type == KeyEventType.KeyDown && e.nativeKeyEvent.repeatCount == 0) send() } }, T.body, singleLine = false, hintLines = if (open) 3 else 1
                    )
                }
                if (!open && answer == null) {
                    val lvl = levelOf(model)
                    val fast = model.models.speed?.takeIf { it.value == "fast" || it.value == "ultrafast" }
                    val canTap = !model.changing && !draft.sending
                    when {
                        lvl != null -> Chip(levelName(lvl.level), canTap, icon = if (fast != null) Icons.Zap else null) { levels = true }
                        fast != null -> Chip(speedLabel(fast.value), canTap, icon = Icons.Zap) { picker = true }
                    }
                }
                if (!open && (running || hint != null)) go()
            }
            if (open) Row(Modifier.padding(start = 4.dp, end = 2.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                add()
                val steering = !fresh && running && draft.text.isNotEmpty() && answer == null
                val choosing = !steering && (fresh || (answer == null && model.sessionId != null))
                // 只有一个模型按钮时不滚动，名字太长就地省略；后面还有电脑按钮才需要横滑
                Row(Modifier.weight(1f).then(if (fresh && model.connections.size > 1) Modifier.horizontalScroll(rememberScrollState()) else Modifier), verticalAlignment = Alignment.CenterVertically) {
                    if (steering) Segmented(listOf("steer" to "插话", "followUp" to "排队"), mode, Modifier.width(140.dp), low = true) { mode = it }
                    else if (choosing) {
                        Chip(modelLine(model), model.models.models.isNotEmpty() && !model.changing && !draft.sending) { picker = true }
                    }
                    if (fresh) tools()
                }
                // 档位固定在发送旁边，不跟着模型名一起被挤出去
                if (choosing) levelOf(model)?.let { Chip(levelName(it.level), !model.changing && !draft.sending) { levels = true } }
                go()
            }
        }
    }
    if (picker) ModelSheet(model) { picker = false }
    if (levels) LevelSheet(model) { levels = false }
}

internal fun levelName(level: String) = when (level) { "" -> "思考"; "off" -> "不思考"; "xhigh" -> "XHigh"; else -> level.replaceFirstChar(Char::uppercase) }

internal fun speedLabel(value: String) = when (value) { "ultrafast" -> "极速"; "fast" -> "快速"; else -> "标准" }
fun modelLine(model: AppModel): String {
    val info = model.models
    val current = info.current ?: model.sessionState?.model
    return listOfNotNull(current?.label ?: "模型", info.speed?.let { speedLabel(it.value) }).joinToString(" · ")
}
/** 只有一档时没什么可选，不显示 */
internal fun levelOf(model: AppModel) = model.models.thinking?.takeIf { it.levels.size > 1 && it.level.isNotEmpty() }

@Composable
fun LevelSheet(model: AppModel, onClose: () -> Unit) {
    val now = levelOf(model) ?: return
    Sheet("思考强度", onClose) {
        now.levels.forEach { level ->
            Row2(levelName(level), enabled = !model.changing, trailing = { if (level == now.level) Ic(Icons.Check, 18.dp, c.accentText) }) {
                onClose(); if (level != now.level) model.chooseLevel(level)
            }
        }
    }
}

@Composable
fun Chip(text: String, enabled: Boolean, icon: ImageVector? = null, onClick: () -> Unit) = Row(
    // 输入框工具栏可横向滚动，先给这一项确定宽度，否则权重文字在无限约束下会被量成零。
    Modifier.width(IntrinsicSize.Max).clip(R.ctl).clickable(enabled = enabled, role = Role.Button, onClick = onClick).height(48.dp).padding(horizontal = 9.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically
) {
    if (icon != null) Ic(icon, 16.dp, c.fg3)
    Text(text, Modifier.weight(1f, fill = false).widthIn(max = 210.dp), c.fg2, style = T.small, maxLines = 1, overflow = TextOverflow.Ellipsis)
    if (enabled) Ic(Icons.Down, 12.dp, c.fg3)
}

@Composable
private fun QueueRow(model: AppModel, item: QueueItem, later: Boolean) = Row(Modifier.fillMaxWidth().padding(bottom = 6.dp).clip(R.pill).background(c.muted).solid().padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
    Text(if (later) "排队" else "插话", color = c.accentText, style = T.tiny)
    Text(item.label, Modifier.weight(1f).padding(horizontal = 10.dp), c.fg2, style = T.small, maxLines = 1, overflow = TextOverflow.Ellipsis)
    if (item.digest != null) { if (later) IconBtn(Icons.Send, "改成插话", size = 16.dp) { model.queueOp("steer", item) }; IconBtn(Icons.Close, "撤回", size = 16.dp) { model.queueOp("remove", item) } } else Spacer(Modifier.height(44.dp))
}

/** 一排可横向滑动的选项，选中的填色 */
@Composable
private fun <V> Options(options: List<Pair<V, String>>, value: V?, enabled: Boolean, onChange: (V) -> Unit) = Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp), Arrangement.spacedBy(8.dp)) {
    options.forEach { (key, label) ->
        val on = key == value
        Box(Modifier.heightIn(min = 44.dp).clip(R.box).background(if (on) c.primary else c.muted).clickable(enabled = enabled, role = Role.RadioButton) { if (!on) onChange(key) }.semantics { selected = on }.padding(horizontal = 15.dp), Alignment.Center) {
            Text(label, color = (if (on) c.onPrimary else c.fg2).copy(alpha = if (enabled) 1f else .5f), style = T.small, fontWeight = FontWeight.Medium)
        }
    }
}

private val codexInstance = Regex("openai-codex-([1-9][0-9]{0,5})-[a-f0-9]{24}")

internal fun providerDisplayName(id: String, badges: Map<String, AccountBadge> = emptyMap()): String = when (id) {
    "openai-codex" -> "Codex"
    "openai" -> "OpenAI"
    "azure-openai-responses" -> "Azure OpenAI"
    "anthropic" -> "Anthropic"
    "google" -> "Google"
    "google-gemini-cli" -> "Gemini CLI"
    "google-antigravity" -> "Antigravity"
    "google-vertex" -> "Vertex AI"
    "openrouter" -> "OpenRouter"
    "deepseek" -> "DeepSeek"
    "opencode-go" -> "OpenCode Go"
    "opencode-zen" -> "OpenCode Zen"
    "commandcode" -> "Command Code"
    "github-copilot" -> "GitHub Copilot"
    "xai" -> "xAI"
    "mistral" -> "Mistral"
    "groq" -> "Groq"
    "ollama" -> "Ollama"
    "lmstudio" -> "LM Studio"
    "minimax" -> "MiniMax"
    "moonshot" -> "Moonshot"
    "zhipu" -> "智谱"
    "qwen" -> "Qwen"
    "volcengine" -> "火山引擎"
    else -> codexInstance.matchEntire(id)?.let {
        val number = it.groupValues[1]
        val text = badges[id]?.text.orEmpty().trim()
        val duplicate = badges.any { (other, badge) -> other != id && badge.text.trim() == text }
        // 纯数字角标可能和另一账号的默认编号相同。
        "ChatGPT " + if (text.isBlank() || duplicate || text.all { ch -> ch.isDigit() }) number else text
    } ?: id
}

@Composable
fun ModelSheet(model: AppModel, onClose: () -> Unit) {
    var query by remember { mutableStateOf("") }
    val info = model.models
    val current = info.current ?: model.sessionState?.model
    val stars = remember(info.favorites) { info.favorites.map { "${it.provider}/${it.id}" }.toSet() }
    val shown = info.models.filter { query.isBlank() || it.label.contains(query.trim(), true) || it.key.contains(query.trim(), true) || providerDisplayName(it.provider, info.accountBadges).contains(query.trim(), true) }
    val order = info.providerOrder.withIndex().associate { it.value to it.index }
    val groups = listOf("收藏" to shown.filter { it.key in stars }) + shown.filter { it.key !in stars }.groupBy { it.provider }.toList().sortedBy { order[it.first] ?: Int.MAX_VALUE }
    Sheet(null, onClose, scroll = false) {
        val speed = info.speed?.takeIf { current != null }
        LazyColumn(Modifier.fillMaxWidth().weight(1f, false)) {
            if (speed != null) item(key = "speed") {
                Note("速度", Modifier.padding(start = 14.dp, bottom = 8.dp))
                Options(listOfNotNull("standard" to "标准", "fast" to "快速", ("ultrafast" to "极速").takeIf { speed.ultrafastSupported }), speed.value, !model.changing) { value -> model.chooseSpeed(current!!, value) }
            }
            item(key = "search") {
                Note("模型", Modifier.padding(start = 14.dp, top = 18.dp, bottom = 8.dp))
                Row(Modifier.padding(horizontal = 14.dp).clip(R.box).background(c.muted).height(46.dp).padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Ic(Icons.Search, 17.dp, c.fg3)
                    Box(Modifier.weight(1f).padding(start = 10.dp)) { Plain(query, { query = it }, "搜索模型") }
                }
            }
            groups.forEach { (name, list) ->
                val title = if (name == "收藏") name else providerDisplayName(name, info.accountBadges)
                if (list.isNotEmpty()) item(key = "g:$name") { Note(title, Modifier.padding(start = 14.dp, top = 14.dp, bottom = 2.dp)) }
                items(list, key = { it.key }) { m ->
                    Row2(m.label, listOfNotNull(providerDisplayName(m.provider, info.accountBadges).takeIf { name == "收藏" }, m.contextWindow?.let { "${count(it)} 上下文" }).joinToString(" · "), enabled = !model.changing, trailing = { if (m.key == current?.key) Ic(Icons.Check, 18.dp, c.accentText) }) {
                        onClose(); if (m.key != current?.key) model.chooseModel(m)
                    }
                }
            }
            if (shown.isEmpty()) item { Note("没有匹配的模型", Modifier.padding(24.dp)) }
        }
    }
}

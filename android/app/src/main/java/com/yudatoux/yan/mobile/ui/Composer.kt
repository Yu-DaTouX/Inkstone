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
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.selection.selectable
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
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.Draft
import com.yudatoux.yan.mobile.core.AccountBadge
import com.yudatoux.yan.mobile.core.ImageInput
import com.yudatoux.yan.mobile.core.Model
import com.yudatoux.yan.mobile.core.ModelsInfo
import com.yudatoux.yan.mobile.core.QueueItem
import com.yudatoux.yan.mobile.core.b64
import com.yudatoux.yan.mobile.core.fromB64
import kotlinx.coroutines.delay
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

private val STOP = Squircle(4.dp)

/** 闲着时是一行；点进去或有内容才展开成两行，露出模型等选项。fresh 是新任务页：一直展开，左下角放 tools；asked 是用户自己点进来的，才弹键盘 */
@Composable
fun Composer(model: AppModel, fresh: Boolean = false, asked: Boolean = false, compact: Boolean = false, strip: (@Composable () -> Unit)? = null, tools: @Composable RowScope.() -> Unit = {}) {
    val context = LocalContext.current
    val key = model.draftKey()
    val draft = model.drafts[key] ?: Draft()
    val answer = model.answerTarget
    val running = model.running && !fresh
    var mode by remember { mutableStateOf("steer") }
    var picker by remember(key) { mutableStateOf(false) }
    val chip = remember { Spot() }
    val converting = model.converting(key)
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
        if (uris.isEmpty() || target == null) return@rememberLauncherForActivityResult
        val app = context.applicationContext
        model.addImages(target) { uris.map { shrink(app, it) } }
    }
    val blank = draft.text.isBlank() && draft.images.isEmpty()
    val open = !compact && (fresh || focused || !blank || converting)
    val steering = !fresh && running && !blank && answer == null
    val idle = answer == null && !running && !converting && draft == Draft()
    val hint = if (idle) model.hint else null
    val fill = { text: String -> model.drafts[key] = (model.drafts[key] ?: Draft()).copy(text = text); focus.requestFocus() }
    // 等页面滑到位再弹键盘，两个动画叠在一起会卡
    if (asked) LaunchedEffect(Unit) { delay(320); focus.requestFocus() }

    val add = @Composable { if (answer == null) IconBtn(Icons.Plus, "添加图片", !draft.sending && !converting && draft.images.size < MAX_IMAGES) { picking = key; pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) } }
    val go = @Composable {
        val ready = model.canSend(draft)
        val stop = running && model.runner != null && blank && answer == null && !model.cached && !model.unauthorized
        val dim = !ready && !stop
        val cover by animateFloatAsState(if (stop) 1f else 0f, Motion.mid(), label = "stop")
        val touch = remember { MutableInteractionSource() }
        Box(
            Modifier.size(50.dp, 48.dp).sink(touch).clickable(touch, null, enabled = stop || hint != null || ready, role = Role.Button) { if (hint != null) { fill(hint); return@clickable }; haptic.performHapticFeedback(HapticFeedbackType.Confirm); if (stop) model.abort() else send() }.semantics { contentDescription = if (hint != null) "填入建议：$hint" else if (stop) "停止" else "发送" }, Alignment.Center
        ) {
            Box(Modifier.size(40.dp).clip(R.ctl).background(if (dim) c.muted else c.primary), Alignment.Center) {
                if (draft.sending) Spinner(16.dp, if (dim) c.fg3 else c.onPrimary) else if (hint != null) Ic(Icons.Fill, 19.dp, c.fg) else Ic(Icons.Send, 19.dp, if (dim) c.fg3 else c.onPrimary)
                // 停止是整面盖上来的，底下一直是能发送的样子：分开换颜色和图标，中间会闪过半截箭头或灰块
                Box(Modifier.fillMaxSize().graphicsLayer { alpha = cover }.background(c.primary), Alignment.Center) { Box(Modifier.size(12.dp).clip(STOP).background(c.onPrimary)) }
                Box(Modifier.fillMaxSize().indication(touch, ripple()))
            }
        }
    }

    Column(Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = bottomGap())) {
        if (!fresh) model.session?.let { session ->
            session.quotaResume?.let { wait ->
                Row(Modifier.fillMaxWidth().padding(bottom = 8.dp).clip(R.pill).background(c.muted).solid().padding(start = 16.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    val time = wait.resetAt?.let { java.text.SimpleDateFormat("HH:mm", java.util.Locale.CHINA).format(java.util.Date(it)) }
                    Note("额度用尽 · " + (time?.let { "$it 自动续跑" } ?: "恢复后自动续跑"), Modifier.weight(1f))
                    TextBtn("取消自动续跑", enabled = !model.cached && !model.unauthorized, style = T.small) { model.cancelQuotaResume(session.id, wait.armedAt) }
                }
            }
        }
        if ((draft.unconfirmed != null || (draft.needsImage && draft.images.isEmpty())) && !draft.sending) Row(Modifier.padding(bottom = 8.dp).clip(R.pill).background(c.muted).solid().padding(start = 16.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (draft.unconfirmed != null) {
                Note(if (draft.needsImage && draft.images.isEmpty()) "上次发送未确认，请核对会话并重新添加图片" else "上次发送未确认，请先核对会话", Modifier.weight(1f))
                Btn("清空草稿") { model.clearRecovered() }
            } else {
                Note("请重新添加图片", Modifier.weight(1f))
                TextBtn(if (draft.text.isBlank()) "清空草稿" else "只留文字") { model.drafts[key] = draft.copy(needsImage = false) }
            }
        }
        val queue = model.queue?.items
        queue?.steering?.forEach { QueueRow(model, it, false) }
        queue?.followUp?.forEach { QueueRow(model, it, true) }
        val pair = if (idle) model.pair else null
        // 收起的动画里还要画着刚才那两个
        val kept = remember { arrayOf(pair) }.also { if (pair != null) it[0] = pair }[0]
        AnimatedVisibility(pair != null, enter = expandVertically(Motion.mid()) + fadeIn(Motion.mid()), exit = shrinkVertically(Motion.mid()) + fadeOut(Motion.mid())) {
            if (kept != null) Box(Modifier.padding(bottom = 8.dp)) { SuggestedReplies(kept, inkColor(model.suggestionInk), model.canSend(Draft(kept.choices.first())), { haptic.performHapticFeedback(HapticFeedbackType.Confirm); model.replyWith(it) }) { if (idle) fill(it) } }
        }
        val under = c.bg
        On(Plane.Lift) { Column(Modifier.fillMaxWidth().lifted(R.pill, c.dark, high = true).glass(R.pill, c.surface, under, c.dark).animateContentSize(Motion.mid())) {
            strip?.invoke()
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
            Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = if (open || answer != null) 18.dp else 4.dp, end = if (open) 18.dp else 2.dp), verticalAlignment = Alignment.CenterVertically) {
                if (!open) add()
                Box(Modifier.weight(1f).padding(top = if (open) 14.dp else 12.dp, bottom = if (open) 4.dp else 14.dp)) {
                    Plain(
                        draft.text, { if (hard.fresh && addsNewline(draft.text, it)) send() else model.drafts[key] = (model.drafts[key] ?: draft).edit(it) },
                        answer?.let { it.placeholder?.ifBlank { null } ?: "回答上面的问题" } ?: if (fresh) "交代一件事" else if (running && open) (if (mode == "steer") "插话，读到后接着做" else "排队，本轮结束后发送") else hint ?: "接着说",
                        Modifier.heightIn(max = if (compact) 48.dp else 160.dp).focusRequester(focus).onFocusChanged { focused = it.isFocused }
                            .onInterceptKeyBeforeSoftKeyboard(hard::note).onPreviewKeyEvent { e -> (hard.isEnter(e) && hard.fresh).also { if (it && e.type == KeyEventType.KeyDown && e.nativeKeyEvent.repeatCount == 0) send() } }, T.body, singleLine = false, hintLines = if (open) 3 else 1
                    )
                }
                if (compact && steering) Segmented(listOf("steer" to "插话", "followUp" to "排队"), mode, Modifier.width(140.dp), low = true) { mode = it }
                else if (!open && answer == null && model.sessionId != null) ModelChip(model, chip, 120.dp, !model.changing && !draft.sending) { picker = true }
                if (!open && (running || hint != null || !blank)) go()
            }
            if (open) Row(Modifier.padding(start = 4.dp, end = 2.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                add()
                val choosing = !steering && (fresh || (answer == null && model.sessionId != null))
                // 只有一个模型按钮时不滚动，名字太长就地省略；后面还有电脑按钮才需要横滑
                Row(Modifier.weight(1f).then(if (fresh && model.connections.size > 1) Modifier.horizontalScroll(rememberScrollState()) else Modifier), verticalAlignment = Alignment.CenterVertically) {
                    if (steering) Segmented(listOf("steer" to "插话", "followUp" to "排队"), mode, Modifier.width(140.dp), low = true) { mode = it }
                    else if (choosing) ModelChip(model, chip, 190.dp, !model.changing && !draft.sending) { picker = true }
                    if (fresh) tools()
                }
                go()
            }
        } }
    }
    if (picker) ModelPanel(model, chip) { picker = false }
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

/** 按钮上只放得下短名字：去掉打头的牌子，后面是数字时才留着（「Gemini 4 Pro」去掉就认不出了） */
internal fun shortName(label: String): String = label.trim().let { full -> full.substringAfter(' ', "").trim().takeIf { it.isNotEmpty() && !it[0].isDigit() } ?: full }

/** 模型和思考强度合成一个按钮，点开是同一个面板 */
@Composable
private fun ModelChip(model: AppModel, spot: Spot, max: Dp, enabled: Boolean, onClick: () -> Unit) {
    val info = model.models
    val name = shortName((info.current ?: model.sessionState?.model)?.label ?: "模型")
    val level = levelOf(model)?.let { levelName(it.level) }
    val fast = info.speed?.value.let { it == "fast" || it == "ultrafast" }
    Row(
        Modifier.spot(spot).clip(R.ctl).clickable(enabled = enabled && info.models.isNotEmpty(), role = Role.Button, onClick = onClick).height(48.dp).padding(horizontal = 8.dp)
            .semantics(mergeDescendants = true) { contentDescription = listOfNotNull("模型与思考强度", modelLine(model), level).joinToString("，") }, Arrangement.spacedBy(5.dp), Alignment.CenterVertically
    ) {
        if (fast) Ic(Icons.Zap, 14.dp, c.fg3)
        Text(name, Modifier.widthIn(max = max), c.fg2, style = T.small, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (level != null) Text(level, color = c.fg3, style = T.small, maxLines = 1)
        if (enabled) Ic(Icons.Down, 12.dp, c.fg3)
    }
}

/** 面板里先列几个：正在用的、收藏的，不够再按电脑端的顺序补；不在目录里的模型不再列入快捷项 */
internal fun quickModels(info: ModelsInfo, current: Model?, limit: Int = 4): List<Model> {
    val stars = info.favorites.map { "${it.provider}/${it.id}" }.toSet()
    return (listOfNotNull(current?.let { now -> info.models.find { it.key == now.key } }) + info.models.filter { it.key in stars } + info.models.filter { it.provider == current?.provider } + info.models).distinctBy { it.key }.take(limit)
}

/** 选完不关，模型、速度、强度可以接着调；点外面收起 */
@Composable
private fun ModelPanel(model: AppModel, spot: Spot, onClose: () -> Unit) {
    var all by remember { mutableStateOf(false) }
    if (all) return ModelSheet(model, onClose)
    val info = model.models
    val current = info.current ?: model.sessionState?.model
    // 打开后顺序不再变：选中的那个不会一点就跳到最上面
    val quick = remember(info.models, info.favorites) { quickModels(info, current) }
    val level = levelOf(model)
    var thinking by remember(level != null) { mutableStateOf(false) }
    val back = { thinking = false }
    Panel(spot, null, onClose, 340.dp, scroll = false, onBack = if (thinking) back else null) {
        val scroll = key(thinking) { rememberScrollState() }
        Column(Modifier.fillMaxWidth().animateContentSize(Motion.mid()).verticalScroll(scroll)) {
            if (thinking && level != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    BackBtn(back)
                    Text("思考强度", Modifier.padding(start = 6.dp), style = T.title)
                }
                level.levels.forEach { value ->
                    val active = level.level == value
                    Row(
                        Modifier.fillMaxWidth().clip(R.row).selectable(active, enabled = !model.changing, role = Role.RadioButton) {
                            if (!active) model.chooseLevel(value)
                            back()
                        }.heightIn(min = 52.dp).padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(levelName(value), Modifier.weight(1f), if (active) c.accentText else c.fg, style = T.item)
                        if (active) Ic(Icons.Check, 18.dp, c.accentText)
                    }
                }
                return@Column
            }
            quick.forEach { m ->
                Row2(m.label, listOfNotNull(providerDisplayName(m.provider, info.accountBadges), m.contextWindow?.let(::count)).joinToString(" · "), enabled = !model.changing, lines = 1, trailing = { if (m.key == current?.key) Ic(Icons.Check, 18.dp, c.accentText, "正在用") }) {
                    if (m.key != current?.key) model.chooseModel(m)
                }
            }
            if (info.models.size > quick.size) Row2("更多模型", trailing = { Ic(Icons.Right, 16.dp, c.fg3) }) { all = true }
            val speed = info.speed?.takeIf { current != null }
            if (speed != null || level != null) PanelLine()
            if (speed != null) {
                Note("速度", Modifier.padding(start = 14.dp, top = 6.dp, bottom = 6.dp))
                Segmented(listOfNotNull("standard" to "标准", "fast" to "快速", ("ultrafast" to "极速").takeIf { speed.ultrafastSupported }), speed.value, Modifier.fillMaxWidth().padding(horizontal = 8.dp), !model.changing) { model.chooseSpeed(current!!, it) }
            }
            if (level != null) Row2("思考强度", enabled = !model.changing, trailing = {
                Text(levelName(level.level), color = c.fg3, style = T.item)
                Spacer(Modifier.width(6.dp))
                Ic(Icons.Right, 16.dp, c.fg3)
            }) { thinking = true }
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
        LazyColumn(Modifier.fillMaxWidth().weight(1f, false)) {
            item(key = "search") {
                Note("模型", Modifier.padding(start = 14.dp, bottom = 8.dp))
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

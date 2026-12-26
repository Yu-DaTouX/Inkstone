package com.yudatoux.yan.mobile.ui

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.BuildConfig
import com.yudatoux.yan.mobile.Notifier
import com.yudatoux.yan.mobile.core.RemoteClient
import com.yudatoux.yan.mobile.core.str
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Composable
private fun Section(title: String, note: String? = null, content: @Composable ColumnScope.() -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(title, Modifier.padding(start = 6.dp, top = 10.dp), c.fg2, style = T.small, fontWeight = FontWeight.Medium)
    Card(pad = 6.dp, content = content)
    if (note != null) Note(note, Modifier.padding(horizontal = 6.dp))
}

internal fun leaveAfterUnpair(scope: CoroutineScope, unpair: suspend () -> Unit, onBack: () -> Unit) {
    scope.launch {
        withContext(NonCancellable) { unpair() }
        ensureActive()
        onBack()
    }
}

@Composable
fun SettingsScreen(model: AppModel, onBack: () -> Unit, onKeepAlive: (Boolean) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val client = model.client
    var ask by remember(client) { mutableStateOf<Confirm?>(null) }
    var removing by remember(client) { mutableStateOf(false) }
    Column(Modifier.fillMaxSize()) {
        TopBar("设置", left = { IconBtn(Icons.Back, "返回", onClick = onBack) })
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 14.dp).padding(bottom = 24.dp).windowInsetsPadding(bottomBar()), Arrangement.spacedBy(8.dp)) {
            Section("外观") { Segmented(listOf("system" to "跟随系统", "light" to "浅色", "dark" to "深色"), model.theme, Modifier.padding(6.dp)) { model.changeTheme(it) } }
            Section("提醒", "开启后会有一条常驻通知，用来保持和电脑的加密连接。锁屏上只显示「有操作等你确认」，不显示内容。") {
                ToggleRow("后台提醒", "审批、提问和任务完成时通知我", model.keepAlive == true) { onKeepAlive(it) }
                if (model.keepAlive == true && !Notifier.allowed(context)) Row2("系统没有允许通知", "点按去系统设置里打开", Icons.Alert, danger = true) { context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)) }
                Row2("收不到提醒？", "把砚加入系统的电池优化白名单") { runCatching { context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) } }
            }
            if (client != null) HostPreferences(model, client)
            if (client != null) Section("这台电脑") {
                Row2(client.connection.computerName, client.connection.fingerprint?.let { "指纹 $it" }, Icons.Monitor) {}
                Row2("解除配对", "这台手机将不能再连接这台电脑", Icons.Trash, danger = true) { if (!removing) ask = Confirm("解除配对", "解除后，要重新扫码才能连接「${client.connection.computerName}」。", "解除配对") {
                    if (!removing) {
                        removing = true
                        leaveAfterUnpair(scope, {
                            try { model.unpair(client) } finally { removing = false }
                        }, onBack)
                    }
                } }
            }
            Row2("更新和源代码", "版本 ${BuildConfig.VERSION_NAME}") { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/Yu-DaTouX/Inkstone/releases"))) } }
        }
    }
    ask?.let { ConfirmDialog(it) { ask = null } }
}

private val groups = listOf(
    Triple("responseDetail", "回复详略", listOf("brief" to "简洁", "standard" to "标准", "detailed" to "详细")),
    Triple("thinkingDisplay", "思考显示", listOf("summarized" to "摘要", "updates" to "实时更新"))
)
private val toggles = listOf(
    "checkpointsEnabled" to "文件检查点", "nativeWebSearch" to "原生联网搜索", "visualAnswers" to "可视化回答", "streamLoopAutoContinue" to "流式输出中断后自动继续", "quotaAutoResume" to "额度恢复后自动继续",
    "promptSuggestions" to "输入建议", "keepAwakeWhileWorking" to "任务运行时防止电脑休眠", "keepAwakeOnBattery" to "使用电池时也保持唤醒"
)
private val modes = listOf("danger" to "有疑问就问我", "all" to "只拦危险操作", "open" to "全部放开")

@Composable
private fun HostPreferences(model: AppModel, client: RemoteClient) {
    var version by remember { mutableIntStateOf(0) }
    var prefs by remember(client) { mutableStateOf<JsonObject?>(null) }
    var error by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var ask by remember { mutableStateOf<Confirm?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(client, version) { error = ""; try { prefs = client.preferences() } catch (cause: CancellationException) { throw cause } catch (_: Exception) { error = "无法读取设置，请检查连接或更新电脑端" } }
    fun save(key: String, value: JsonPrimitive, confirmed: Boolean) {
        val expected = prefs?.get(key) ?: return
        if (busy || expected == value) return
        busy = true; error = ""
        scope.launch {
            try { prefs = client.setPreference(buildJsonObject { put("key", key); put("value", value); put("expected", expected); if (confirmed) put("confirmed", true) }) }
            catch (cause: CancellationException) { throw cause } catch (_: Exception) { error = "没有保存，或已在其他设备上改过"; prefs = null } finally { busy = false }
        }
    }
    val now = prefs
    fun flag(key: String) = (now?.get(key) as? JsonPrimitive)?.booleanOrNull == true
    Section("电脑端全局设置", "会影响这台电脑上的所有会话。") {
        if (error.isNotEmpty()) Row2(error, "点按刷新", Icons.Refresh) { version++ }
        if (now == null) { if (error.isEmpty()) Box(Modifier.padding(16.dp)) { Spinner() }; return@Section }
        val mode = now.str("permissionMode")
        Note("执行权限", Modifier.padding(start = 10.dp, top = 8.dp))
        Segmented(modes, mode, Modifier.padding(6.dp), !busy) { next ->
            val looser = modes.indexOfFirst { it.first == next } > modes.indexOfFirst { it.first == mode }
            if (!looser) save("permissionMode", JsonPrimitive(next), false)
            else ask = Confirm(modes.first { it.first == next }.second, if (next == "open") "切换后，所有会话里的任何操作都不再询问，包括删除整个磁盘、读取账号与 Key、安装插件。" else "切换后，看不懂的命令和修改项目外文件不再询问，只拦确定危险的操作。对所有会话生效。", if (next == "open") "确认全部放开" else "确认切换") { save("permissionMode", JsonPrimitive(next), true) }
        }
        ToggleRow("写入项目外文件前询问", on = mode == "danger" && flag("guardOutsideWrites"), enabled = !busy && mode == "danger") { on ->
            if (on) save("guardOutsideWrites", JsonPrimitive(true), false) else ask = Confirm("关闭询问", "关闭后，砚写入项目外文件时不再单独询问。", "确认关闭") { save("guardOutsideWrites", JsonPrimitive(false), true) }
        }
        groups.forEach { (key, name, options) -> Note(name, Modifier.padding(start = 10.dp, top = 8.dp)); Segmented(options, now.str(key), Modifier.padding(6.dp), !busy) { save(key, JsonPrimitive(it), false) } }
        toggles.forEach { (key, name) -> val usable = key != "keepAwakeOnBattery" || flag("keepAwakeWhileWorking"); ToggleRow(name, on = usable && flag(key), enabled = !busy && usable) { save(key, JsonPrimitive(it), false) } }
    }
    ask?.let { ConfirmDialog(it) { ask = null } }
}

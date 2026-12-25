package com.yudatoux.yan.mobile.ui

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.Pairing
import com.yudatoux.yan.mobile.core.parsePairing
import kotlinx.coroutines.launch

@Composable
fun PairScreen(model: AppModel, onBack: (() -> Unit)?) {
    var text by remember { mutableStateOf("") }
    var target by remember { mutableStateOf<Pairing?>(null) }
    var name by remember { mutableStateOf(AppModel.deviceName()) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    fun read(value: String) { target = parsePairing(value); error = if (target == null) "这不是砚的配对链接，请在电脑上重新生成二维码" else "" }
    val scan = rememberLauncherForActivityResult(ScanContract()) { it.contents?.let(::read) }
    fun connect() {
        val t = target ?: return
        busy = true; error = ""
        scope.launch { try { model.finishPairing(t, name.trim().ifEmpty { AppModel.deviceName() }) } catch (cause: Exception) { error = cause.message ?: "配对失败"; busy = false } }
    }
    // 不管给不给都继续：没有内网权限时还能走中继
    val local = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { connect() }

    Column(Modifier.fillMaxSize()) {
        if (onBack != null) TopBar("添加电脑", left = { IconBtn(Icons.Back, "返回", onClick = onBack) }) else Spacer(Modifier.windowInsetsTopHeight(WindowInsets.safeDrawing).padding(top = 40.dp))
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().windowInsetsPadding(bottomBar()).padding(horizontal = 24.dp, vertical = 24.dp).widthIn(max = 520.dp).align(Alignment.CenterHorizontally),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            val t = target
            if (t == null) {
                Text("连接你的电脑", fontSize = 26.sp, lineHeight = 34.sp, fontWeight = FontWeight.SemiBold)
                Text("在电脑上打开砚，进入「设置 → 手机与远程」，生成二维码后用这台手机扫一扫。", color = c.fg2)
                Spacer(Modifier.height(8.dp))
                Btn("扫描二维码", Modifier.fillMaxWidth(), Kind.Primary) {
                    error = ""
                    runCatching { scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("对准电脑上的配对二维码").setOrientationLocked(false).setBeepEnabled(false)) }
                        .onFailure { error = "打不开相机，请改用粘贴链接" }
                }
                OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth(), placeholder = { Text("或者粘贴配对链接", color = c.fg3) }, shape = R.ctl, maxLines = 4)
                if (text.isNotBlank()) Btn("下一步", Modifier.fillMaxWidth()) { read(text) }
            } else {
                Text("连接到 ${t.computerName}", fontSize = 26.sp, lineHeight = 34.sp, fontWeight = FontWeight.SemiBold)
                Text("请核对下面的指纹和电脑上显示的一致，再继续。", color = c.fg2)
                Card {
                    Note("电脑指纹")
                    Text(t.fingerprint, Modifier.padding(top = 4.dp), fontFamily = FontFamily.Monospace, fontSize = 18.sp)
                    Note("通道：" + listOfNotNull("内网".takeIf { t.config.direct != null }, "公网中继".takeIf { t.config.join != null }).joinToString(" + "), Modifier.padding(top = 10.dp))
                }
                OutlinedTextField(name, { name = it.take(60) }, Modifier.fillMaxWidth(), label = { Text("这台手机的名字") }, singleLine = true, shape = R.ctl)
                Note("连接后，这台手机可以查看会话、发送消息、批准操作和改电脑设置。")
                Btn(if (busy) "正在连接…" else "确认连接", Modifier.fillMaxWidth(), Kind.Primary, !busy) {
                    if (Build.VERSION.SDK_INT >= 37 && t.config.direct != null) local.launch(Manifest.permission.ACCESS_LOCAL_NETWORK) else connect()
                }
                Btn("取消", Modifier.fillMaxWidth(), enabled = !busy) { target = null; error = "" }
            }
            if (error.isNotEmpty()) Text(error, color = c.fail)
        }
    }
}

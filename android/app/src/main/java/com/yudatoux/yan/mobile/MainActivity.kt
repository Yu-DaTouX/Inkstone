package com.yudatoux.yan.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.SideEffect
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import com.yudatoux.yan.mobile.ui.InkstoneTheme
import com.yudatoux.yan.mobile.ui.Root

class MainActivity : ComponentActivity() {
    private val model get() = (application as InkstoneApp).model

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen().setKeepOnScreenCondition { model.booting }
        super.onCreate(savedInstanceState)
        setContent {
            val oled = model.theme == "oled"
            val dark = when (model.theme) { "dark", "oled" -> true; "light" -> false; else -> isSystemInDarkTheme() }
            SideEffect {
                val clear = android.graphics.Color.TRANSPARENT
                val style = if (dark) SystemBarStyle.dark(clear) else SystemBarStyle.light(clear, clear)
                enableEdgeToEdge(style, style)
            }
            InkstoneTheme(dark, oled) { if (!model.booting) Root(model) }
        }
    }
}

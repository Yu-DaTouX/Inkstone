package com.yudatoux.yan.mobile.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.yudatoux.yan.mobile.core.AppJson
import com.yudatoux.yan.mobile.core.Connection
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** 配对记录里有设备令牌和私钥：用系统 Keystore 里导不出来的密钥加密后落盘。其余偏好明文存 */
class Store(context: Context) {
    private val file = File(context.filesDir, "connections.bin")
    private val prefs = context.getSharedPreferences("inkstone", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build()
            )
            generateKey()
        }
    }

    fun loadConnections(): List<Connection> = runCatching {
        if (!file.exists()) return emptyList()
        val raw = file.readBytes()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, IV))
        AppJson.decodeFromString<List<Connection>>(cipher.doFinal(raw, IV, raw.size - IV).decodeToString())
    }.getOrDefault(emptyList())

    fun saveConnections(list: List<Connection>) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val next = File(file.parentFile, "connections.tmp")
        next.writeBytes(cipher.iv + cipher.doFinal(AppJson.encodeToString(list).toByteArray()))
        check(next.renameTo(file)) { "配对记录没存上，请检查手机存储空间" }
    }

    var activeId: String?
        get() = prefs.getString("activeId", null)
        set(value) = prefs.edit().putString("activeId", value).apply()
    var theme: String
        get() = prefs.getString("theme", "system")!!
        set(value) = prefs.edit().putString("theme", value).apply()
    var grouped: Boolean
        get() = prefs.getBoolean("grouped", true)
        set(value) = prefs.edit().putBoolean("grouped", value).apply()
    var sideWidth: Float?
        get() = prefs.getFloat("sideWidth", 0f).takeIf { it > 0 }
        set(value) = prefs.edit().putFloat("sideWidth", value ?: 0f).apply()
    /** 后台保持连接并提醒；null 表示还没问过 */
    var keepAlive: Boolean?
        get() = if (prefs.contains("keepAlive")) prefs.getBoolean("keepAlive", false) else null
        set(value) = prefs.edit().putBoolean("keepAlive", value == true).apply()
    /** 旧版（网页套壳）配对的搬运进度：0 没搬，1 搬完待清理，2 完成 */
    var legacyStep: Int
        get() = prefs.getInt("legacyStep", 0)
        set(value) = prefs.edit().putInt("legacyStep", value).commit().let { }

    private companion object { const val ALIAS = "inkstone-store"; const val IV = 12 }
}

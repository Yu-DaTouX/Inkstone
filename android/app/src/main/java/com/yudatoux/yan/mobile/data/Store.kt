package com.yudatoux.yan.mobile.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.yudatoux.yan.mobile.core.AppJson
import com.yudatoux.yan.mobile.core.Connection
import com.yudatoux.yan.mobile.core.Reminders
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import com.yudatoux.yan.mobile.core.b64u
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** 读不出时返回 null，别当成没配对过去覆盖。校验不过说明密钥已经换了，旧记录再也解不开，只能重新配对 */
internal fun readPairings(read: () -> List<Connection>): List<Connection>? =
    try { read() } catch (_: AEADBadTagException) { emptyList() } catch (_: Exception) { null }

/** 配对记录里有设备令牌和私钥：用系统 Keystore 里导不出来的密钥加密后落盘。其余偏好明文存 */
class Store(context: Context) {
    private val file = File(context.filesDir, "connections.bin")
    private val root = File(context.noBackupFilesDir, "remote-v1")
    private val io = Dispatchers.IO.limitedParallelism(1)
    private val retired = mutableSetOf<String>()
    private val prefs = context.getSharedPreferences("inkstone", Context.MODE_PRIVATE)

    @Synchronized private fun key(): SecretKey {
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

    fun loadConnections(): List<Connection>? = readPairings {
        if (!file.exists()) return@readPairings emptyList()
        val raw = file.readBytes()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, IV))
        AppJson.decodeFromString<List<Connection>>(cipher.doFinal(raw, IV, raw.size - IV).decodeToString())
    }

    fun saveConnections(list: List<Connection>) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val next = File(file.parentFile, "connections.tmp")
        next.writeBytes(cipher.iv + cipher.doFinal(AppJson.encodeToString(list).toByteArray()))
        check(next.renameTo(file)) { "配对记录没存上，请检查手机存储空间" }
    }

    private fun digest(name: String) = MessageDigest.getInstance("SHA-256").digest(name.toByteArray()).b64u()

    // 同一设备的读、改、写串行；撤销后到达的旧请求不得重新创建缓存。
    suspend fun <T> local(owner: String, operation: Local.() -> T): T = withContext(io) {
        check(owner !in retired) { "配对已移除" }
        Local(File(root, digest(owner))).operation()
    }

    suspend fun forget(owner: String) = withContext(io) {
        retired.add(owner)
        File(root, digest(owner)).deleteRecursively()
    }

    inner class Local(private val dir: File) {
        private fun path(kind: String, sid: String) = File(dir, kind + "-" + digest(sid))
        private fun aad(f: File) = (dir.name + "/" + f.name).toByteArray()
        fun remove(kind: String, sid: String) { path(kind, sid).delete() }

        fun read(kind: String, sid: String): String? {
            val f = path(kind, sid)
            if (!f.exists()) return null
            val raw = f.readBytes()
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, IV))
            cipher.updateAAD(aad(f))
            return cipher.doFinal(raw, IV, raw.size - IV).decodeToString()
        }

        fun write(kind: String, sid: String, text: String, limit: Int) {
            dir.mkdirs()
            val f = path(kind, sid)
            val tmp = File(dir, "pending.tmp")
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            cipher.updateAAD(aad(f))
            tmp.writeBytes(cipher.iv + cipher.doFinal(text.toByteArray()))
            check(tmp.renameTo(f)) { "本地保存失败，请检查手机存储空间" }
            dir.listFiles()?.filter { it.name.startsWith("$kind-") && it != f }
                ?.sortedByDescending { it.lastModified() }?.drop(limit - 1)?.forEach { it.delete() }
        }
    }

    var activeId: String?
        get() = prefs.getString("activeId", null)
        set(value) = prefs.edit().putString("activeId", value).apply()
    var theme: String
        get() = prefs.getString("theme", "system")!!
        set(value) = prefs.edit().putString("theme", value).apply()
    var grouped: Boolean
        get() = prefs.getBoolean("grouped", false)
        set(value) = prefs.edit().putBoolean("grouped", value).apply()
    var sideWidth: Float?
        get() = prefs.getFloat("sideWidth", 0f).takeIf { it > 0 }
        set(value) = prefs.edit().putFloat("sideWidth", value ?: 0f).apply()
    /** 旧版只有总开关，两个分项都沿用它。null 表示还没问过。 */
    var reminders: Reminders?
        get() {
            if (!prefs.contains("keepAlive")) return null
            val old = prefs.getBoolean("keepAlive", false)
            return Reminders(prefs.getBoolean("notifyAsk", old), prefs.getBoolean("notifyDone", old))
        }
        set(value) {
            if (value == null) return
            prefs.edit().putBoolean("keepAlive", value.enabled)
                .putBoolean("notifyAsk", value.ask).putBoolean("notifyDone", value.done).apply()
        }
    /** 旧版（网页套壳）配对的搬运进度：0 没搬，1 搬完待清理，2 完成 */
    var legacyStep: Int
        get() = prefs.getInt("legacyStep", 0)
        set(value) = prefs.edit().putInt("legacyStep", value).commit().let { }

    private companion object { const val ALIAS = "inkstone-store"; const val IV = 12 }
}

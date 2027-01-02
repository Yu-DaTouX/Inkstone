package com.yudatoux.yan.mobile.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject

private val PAYLOAD = Regex("(?:^|#)p=([A-Za-z0-9_-]+)")
private val WS_URL = Regex("^wss?://[^\\s/]+.*")

internal fun backupJoins(join: String?, raw: List<String>?): List<String> =
    if (join == null) emptyList() else raw.orEmpty().asSequence()
        .filter { it != join && it.length <= 2048 && WS_URL.matches(it) }.distinct().take(3).toList()

/** 认 https://…/r/#p=、http://100.x.x.x:37892/#p=、yan://relay#p= 和单独的 #p=；带了指纹但和公钥对不上就当坏链接 */
fun parsePairing(input: String): Pairing? = runCatching {
    val raw = AppJson.parseToJsonElement(PAYLOAD.find(input.trim())!!.groupValues[1].fromB64u().decodeToString()).jsonObject
    if ((raw["v"] as? JsonPrimitive)?.intOrNull != 2 || raw.str("k") != "yan" || raw.str("m") != "phone") return null
    val join = raw.str("r")?.takeIf(WS_URL::matches)
    val backups = backupJoins(join, (raw["b"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull })
    val direct = (raw["d"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.takeIf(WS_URL::matches) }?.take(6).orEmpty()
    if (join == null && direct.isEmpty()) return null
    val hostKey = raw.str("s")!!
    if (hostKey.fromB64u().size != KEY_BYTES) return null
    val fingerprint = Crypto.fingerprint(hostKey)
    if (raw.str("f").let { !it.isNullOrEmpty() && it != fingerprint }) return null
    Pairing(
        RelayConfig(join, direct.ifEmpty { null }, hostKey, Crypto.randomBytes(KEY_BYTES).b64u(), backups.ifEmpty { null }),
        raw.str("c")!!, raw.str("y")!!, raw.str("n")?.trim()?.take(60)?.ifEmpty { null } ?: "Inkstone", fingerprint
    )
}.getOrNull()

package com.yudatoux.yan.mobile.core

import org.bouncycastle.math.ec.rfc7748.X25519
import org.bouncycastle.crypto.kems.MLKEMExtractor
import org.bouncycastle.crypto.params.MLKEMParameters
import org.bouncycastle.crypto.params.MLKEMPrivateKeyParameters
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

// 和电脑端 src/shared/relay-crypto.ts 逐字节对应：X25519 三次 DH + HKDF-SHA256 + AES-256-GCM 计数帧
const val KEY_BYTES = 32
const val RELAY_VERSION = 2
private const val LABEL = "reef-v2"
private const val INFO = "reef-v2 keys"
private const val REPLACED_LABEL = "reef-v2:replaced\u0000"

fun ByteArray.b64u(): String = Base64.getUrlEncoder().withoutPadding().encodeToString(this)
fun String.fromB64u(): ByteArray = Base64.getUrlDecoder().decode(trimEnd('='))
fun ByteArray.b64(): String = Base64.getEncoder().encodeToString(this)
fun String.fromB64(): ByteArray = Base64.getDecoder().decode(this)

class RelayKem(val publicKey: ByteArray, val cipherText: ByteArray, val sharedSecret: ByteArray)

class RelayOffer(seed: ByteArray = Crypto.randomBytes(64)) : AutoCloseable {
    private val key = try { MLKEMPrivateKeyParameters(MLKEMParameters.ml_kem_1024, seed) } finally { seed.fill(0) }
    val publicKey: ByteArray = key.publicKey
    fun receive(raw: String): RelayKem {
        require(raw.length == 2091) { "ML-KEM 密文长度不对" }
        val bytes = raw.fromB64u()
        require(bytes.size == 1568 && bytes.b64u() == raw) { "ML-KEM 密文编码不对" }
        return RelayKem(publicKey, bytes, MLKEMExtractor(key).extractSecret(bytes))
    }
    override fun close() = key.destroy()
}

object Crypto {
    private val random = SecureRandom()
    fun randomBytes(n: Int): ByteArray = ByteArray(n).also(random::nextBytes)

    fun publicKey(secret: ByteArray): ByteArray = ByteArray(KEY_BYTES).also { X25519.scalarMultBase(secret, 0, it, 0) }

    private fun ecdh(secret: ByteArray, publicRaw: ByteArray): ByteArray {
        require(publicRaw.size == KEY_BYTES) { "公钥格式不对（可能是旧版本的配对，请重新配对）" }
        val out = ByteArray(KEY_BYTES)
        // 低阶点会算出全零，返回 false，拒掉
        check(X25519.calculateAgreement(secret, 0, publicRaw, 0, out, 0)) { "密钥交换失败" }
        return out
    }

    fun sha256(vararg parts: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").run { parts.forEach(::update); digest() }

    private fun hmac(key: ByteArray, vararg parts: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run {
        init(SecretKeySpec(key, "HmacSHA256")); parts.forEach(::update); doFinal()
    }

    fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
        val prk = hmac(salt, ikm)
        var out = ByteArray(0)
        var block = ByteArray(0)
        var i = 1
        while (out.size < length) {
            block = hmac(prk, block, info, byteArrayOf(i++.toByte()))
            out += block
        }
        return out.copyOf(length)
    }

    fun fingerprint(hostKey: String): String =
        sha256(hostKey.fromB64u()).take(8).joinToString("") { "%02X".format(it) }.chunked(4).joinToString("-")

    class Keys(val send: ByteArray, val recv: ByteArray)

    fun clientKeys(clientSecret: ByteArray, ephSecret: ByteArray, hostRaw: ByteArray, hostEphRaw: ByteArray, kem: RelayKem? = null): Keys {
        val dh = ecdh(ephSecret, hostEphRaw) + ecdh(ephSecret, hostRaw) + ecdh(clientSecret, hostEphRaw)
        val label = if (kem == null) LABEL else "reef-v2+ml-kem-1024"
        val salt = sha256(label.toByteArray(), hostRaw, publicKey(clientSecret), publicKey(ephSecret), hostEphRaw,
            kem?.publicKey ?: byteArrayOf(), kem?.cipherText ?: byteArrayOf())
        val ikm = if (kem == null) dh else dh + kem.sharedSecret
        val okm = hkdf(ikm, salt, (if (kem == null) INFO else "$label keys").toByteArray(), 64)
        ikm.fill(0)
        return Keys(okm.copyOfRange(0, 32), okm.copyOfRange(32, 64))
    }

    fun pairingReplacedProof(clientSecret: ByteArray, hostRaw: ByteArray): String {
        val shared = ecdh(clientSecret, hostRaw)
        val clientPub = publicKey(clientSecret)
        return sha256(REPLACED_LABEL.toByteArray(), shared, hostRaw, clientPub).b64u()
    }

    fun verifyPairingReplacedProof(proof: String?, clientSecret: ByteArray, hostRaw: ByteArray): Boolean {
        if (proof.isNullOrEmpty()) return false
        val expected = runCatching { pairingReplacedProof(clientSecret, hostRaw) }.getOrNull() ?: return false
        return MessageDigest.isEqual(expected.toByteArray(), proof.toByteArray())
    }
}

/** 加密帧：x.<b64u(8 字节计数 + 密文)>；收发各自从 0 计数，对不上就是重放或乱序。只能在单线程里用 */
class SealedChannel(private val keys: Crypto.Keys) {
    private var sent = 0L
    private var received = 0L

    private fun crypt(mode: Int, key: ByteArray, counter: ByteArray, data: ByteArray, offset: Int): ByteArray =
        Cipher.getInstance("AES/GCM/NoPadding").run {
            init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, ByteArray(4) + counter))
            doFinal(data, offset, data.size - offset)
        }

    fun sealBytes(plain: ByteArray): String {
        val ctr = ByteBuffer.allocate(8).putLong(sent++).array()
        return "x." + (ctr + crypt(Cipher.ENCRYPT_MODE, keys.send, ctr, plain, 0)).b64u()
    }

    fun seal(text: String): String = sealBytes(text.toByteArray())

    fun openBytes(frame: String): ByteArray {
        require(frame.startsWith("x.")) { "不是加密帧" }
        val bytes = frame.substring(2).fromB64u()
        require(bytes.size >= 24) { "加密帧太短" }
        require(ByteBuffer.wrap(bytes, 0, 8).long == received) { "加密帧计数不对（重放或乱序）" }
        val plain = crypt(Cipher.DECRYPT_MODE, keys.recv, bytes.copyOf(8), bytes, 8)
        received++
        return plain
    }

    fun open(frame: String): String = openBytes(frame).decodeToString()
}

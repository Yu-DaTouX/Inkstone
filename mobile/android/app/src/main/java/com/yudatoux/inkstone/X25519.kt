package com.yudatoux.inkstone

import java.security.SecureRandom

// X25519（RFC 7748），照 TweetNaCl 的 crypto_scalarmult 移植：16 个 16 位的分量，常数时间选择。
// 安卓 13 以前系统没有 XDH，所以自己带一份；结果和桌面端 node:crypto、手机 JS 的 @noble 一致（见 scripts 里的对照测试）。
object X25519 {
  const val KEY_BYTES = 32

  private val A24 = LongArray(16).also { it[0] = 0xDB41; it[1] = 1 }
  private val BASE = ByteArray(KEY_BYTES).also { it[0] = 9 }
  private val random by lazy { SecureRandom() }

  fun newSecret(): ByteArray = ByteArray(KEY_BYTES).also { random.nextBytes(it) }

  fun publicKey(secret: ByteArray): ByteArray = scalarMult(secret, BASE)

  // 对方公钥是低阶点时结果全零，直接拒绝
  fun sharedSecret(secret: ByteArray, peer: ByteArray): ByteArray {
    val out = scalarMult(secret, peer)
    var acc = 0
    for (b in out) acc = acc or b.toInt()
    if (acc == 0) throw IllegalArgumentException("key exchange failed")
    return out
  }

  fun scalarMult(n: ByteArray, p: ByteArray): ByteArray {
    require(n.size == KEY_BYTES && p.size == KEY_BYTES) { "X25519 key must be 32 bytes" }
    val z = n.copyOf()
    z[31] = ((z[31].toInt() and 127) or 64).toByte()
    z[0] = (z[0].toInt() and 248).toByte()
    val x = unpack(p)
    val a = LongArray(16)
    val b = x.copyOf()
    val c = LongArray(16)
    val d = LongArray(16)
    val e = LongArray(16)
    val f = LongArray(16)
    a[0] = 1
    d[0] = 1
    for (i in 254 downTo 0) {
      val r = (z[i ushr 3].toInt() ushr (i and 7)) and 1
      sel(a, b, r)
      sel(c, d, r)
      add(e, a, c)
      sub(a, a, c)
      add(c, b, d)
      sub(b, b, d)
      mul(d, e, e)
      mul(f, a, a)
      mul(a, c, a)
      mul(c, b, e)
      add(e, a, c)
      sub(a, a, c)
      mul(b, a, a)
      sub(c, d, f)
      mul(a, c, A24)
      add(a, a, d)
      mul(c, c, a)
      mul(a, d, f)
      mul(d, b, x)
      mul(b, e, e)
      sel(a, b, r)
      sel(c, d, r)
    }
    inv(c, c)
    mul(a, a, c)
    return pack(a)
  }

  private fun unpack(n: ByteArray): LongArray {
    val o = LongArray(16)
    for (i in 0 until 16) o[i] = (n[2 * i].toLong() and 0xff) + ((n[2 * i + 1].toLong() and 0xff) shl 8)
    o[15] = o[15] and 0x7fff
    return o
  }

  private fun carry(o: LongArray) {
    for (i in 0 until 16) {
      o[i] += 1L shl 16
      val c = o[i] shr 16
      if (i < 15) o[i + 1] += c - 1 else o[0] += 38 * (c - 1)
      o[i] -= c shl 16
    }
  }

  private fun sel(p: LongArray, q: LongArray, bit: Int) {
    val c = (bit - 1).toLong().inv()
    for (i in 0 until 16) {
      val t = c and (p[i] xor q[i])
      p[i] = p[i] xor t
      q[i] = q[i] xor t
    }
  }

  private fun pack(n: LongArray): ByteArray {
    val t = n.copyOf()
    val m = LongArray(16)
    carry(t)
    carry(t)
    carry(t)
    for (j in 0 until 2) {
      m[0] = t[0] - 0xffed
      for (i in 1 until 15) {
        m[i] = t[i] - 0xffff - ((m[i - 1] shr 16) and 1)
        m[i - 1] = m[i - 1] and 0xffff
      }
      m[15] = t[15] - 0x7fff - ((m[14] shr 16) and 1)
      val b = ((m[15] shr 16) and 1).toInt()
      m[14] = m[14] and 0xffff
      sel(t, m, 1 - b)
    }
    val o = ByteArray(KEY_BYTES)
    for (i in 0 until 16) {
      o[2 * i] = (t[i] and 0xff).toByte()
      o[2 * i + 1] = (t[i] shr 8).toByte()
    }
    return o
  }

  private fun add(o: LongArray, a: LongArray, b: LongArray) {
    for (i in 0 until 16) o[i] = a[i] + b[i]
  }

  private fun sub(o: LongArray, a: LongArray, b: LongArray) {
    for (i in 0 until 16) o[i] = a[i] - b[i]
  }

  private fun mul(o: LongArray, a: LongArray, b: LongArray) {
    val t = LongArray(31)
    for (i in 0 until 16) for (j in 0 until 16) t[i + j] += a[i] * b[j]
    for (i in 0 until 15) t[i] += 38 * t[i + 16]
    for (i in 0 until 16) o[i] = t[i]
    carry(o)
    carry(o)
  }

  private fun inv(o: LongArray, input: LongArray) {
    val c = input.copyOf()
    for (a in 253 downTo 0) {
      mul(c, c, c)
      if (a != 2 && a != 4) mul(c, c, input)
    }
    for (a in 0 until 16) o[a] = c[a]
  }
}

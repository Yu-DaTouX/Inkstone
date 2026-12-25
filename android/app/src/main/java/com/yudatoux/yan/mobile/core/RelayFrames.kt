package com.yudatoux.yan.mobile.core

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.zip.Deflater
import java.util.zip.Inflater

const val INNER_FRAME_BINARY: Byte = 0x00
const val INNER_FRAME_DEFLATE: Byte = 0x01
private const val MIN_COMPRESS_BYTES = 512

data class DecodedInnerFrame(val header: JsonObject, val bytes: ByteArray? = null, val text: String? = null)

object RelayFrames {
    fun deflateRaw(input: ByteArray): ByteArray {
        val deflater = Deflater(Deflater.DEFAULT_COMPRESSION, true)
        try {
            deflater.setInput(input)
            deflater.finish()
            val out = ByteArrayOutputStream(input.size)
            val buf = ByteArray(4096)
            while (!deflater.finished()) {
                val n = deflater.deflate(buf)
                if (n > 0) out.write(buf, 0, n)
            }
            return out.toByteArray()
        } finally {
            deflater.end()
        }
    }

    fun inflateRaw(input: ByteArray): ByteArray {
        val inflater = Inflater(true)
        try {
            inflater.setInput(input)
            val out = ByteArrayOutputStream(input.size * 2)
            val buf = ByteArray(4096)
            while (!inflater.finished()) {
                val n = inflater.inflate(buf)
                if (n > 0) out.write(buf, 0, n)
                else if (inflater.needsInput() || inflater.needsDictionary()) break
            }
            return out.toByteArray()
        } finally {
            inflater.end()
        }
    }

    fun encodeBinary(header: JsonObject, payload: ByteArray, compress: Boolean = false): ByteArray {
        val withMarker = buildJsonObject {
            for ((k, v) in header) put(k, v)
            put("$", JsonPrimitive("b"))
        }
        val headerBytes = withMarker.toString().toByteArray(Charsets.UTF_8)
        val raw = ByteArray(1 + 4 + headerBytes.size + payload.size)
        raw[0] = INNER_FRAME_BINARY
        ByteBuffer.wrap(raw, 1, 4).putInt(headerBytes.size)
        System.arraycopy(headerBytes, 0, raw, 5, headerBytes.size)
        System.arraycopy(payload, 0, raw, 5 + headerBytes.size, payload.size)
        if (compress && raw.size >= MIN_COMPRESS_BYTES) {
            val deflated = deflateRaw(raw)
            if (deflated.size + 1 < raw.size) {
                return byteArrayOf(INNER_FRAME_DEFLATE) + deflated
            }
        }
        return raw
    }

    fun decode(bytes: ByteArray): DecodedInnerFrame {
        require(bytes.isNotEmpty()) { "Empty inner frame" }
        if (bytes[0] == INNER_FRAME_DEFLATE) {
            return decode(inflateRaw(bytes.copyOfRange(1, bytes.size)))
        }
        if (bytes[0] == INNER_FRAME_BINARY) {
            require(bytes.size >= 5) { "Truncated binary inner frame" }
            val headerLen = ByteBuffer.wrap(bytes, 1, 4).int
            require(headerLen >= 0 && 5 + headerLen <= bytes.size) { "Invalid binary inner frame header length" }
            val rawHeader = AppJson.parseToJsonElement(bytes.copyOfRange(5, 5 + headerLen).decodeToString()).jsonObject
            val payload = bytes.copyOfRange(5 + headerLen, bytes.size)
            val field = rawHeader.str("$")
            val clean = buildJsonObject {
                for ((k, v) in rawHeader) if (k != "$") put(k, v)
            }
            return when (field) {
                "b" -> DecodedInnerFrame(clean, bytes = payload)
                "s" -> DecodedInnerFrame(clean, text = payload.decodeToString())
                else -> DecodedInnerFrame(clean)
            }
        }
        val obj = AppJson.parseToJsonElement(bytes.decodeToString()).jsonObject
        return DecodedInnerFrame(obj)
    }
}

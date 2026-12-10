package com.yudatoux.inkstone

import android.os.Build
import com.facebook.react.bridge.*

/**
 * Reads the Material You tonal palettes (Android 12+) as hex strings, so JS can build the
 * M3 scheme with plain colors (PlatformColor values cannot be mixed, interpolated or passed to SVG).
 * Shade order matches SHADES; JS maps each shade to its M3 tone.
 */
class DynamicColorModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "InkstoneDynamicColor"

  private fun palettes(): WritableMap? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
    return try {
      val res = context.resources
      val pkg = "android"
      val out = Arguments.createMap()
      for (group in GROUPS) {
        val list = Arguments.createArray()
        for (shade in SHADES) {
          val id = res.getIdentifier("system_${group}_$shade", "color", pkg)
          if (id == 0) return null
          list.pushString(String.format("#%06X", 0xFFFFFF and context.getColor(id)))
        }
        out.putArray(group, list)
      }
      out
    } catch (_: Exception) { null }
  }

  override fun getConstants(): MutableMap<String, Any?> = hashMapOf("palettes" to palettes()?.toHashMap())

  @ReactMethod fun get(promise: Promise) { promise.resolve(palettes()) }

  companion object {
    val GROUPS = listOf("accent1", "accent2", "accent3", "neutral1", "neutral2")
    val SHADES = listOf(0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000)
  }
}

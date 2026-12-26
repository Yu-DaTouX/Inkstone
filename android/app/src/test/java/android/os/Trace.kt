package android.os

// 本地 JVM 的 Android 桩会抛错；只替代 Compose 组合时的性能标记。
object Trace {
    @JvmStatic fun beginSection(name: String) {}
    @JvmStatic fun endSection() {}
}

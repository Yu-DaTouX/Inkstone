plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "com.yudatoux.yan.mobile"
    compileSdk = 37
    defaultConfig {
        // 和旧的 Capacitor 版同一个包名：覆盖安装后由 LegacyPairing 把 WebView 里的配对搬过来
        applicationId = "com.yudatoux.yan.mobile"
        minSdk = 26
        targetSdk = 37
        // 版本号由打包流程传入：-PyanVersionCode=… -PyanVersionName=…
        versionCode = (findProperty("yanVersionCode") as String? ?: "1").toInt()
        versionName = findProperty("yanVersionName") as String? ?: "0.0.0-dev"
    }
    // 正式签名：设了 YAN_ANDROID_KEYSTORE 等环境变量才启用，和旧工程用同一套变量
    val keystore = System.getenv("YAN_ANDROID_KEYSTORE")
    if (keystore != null) signingConfigs.create("release") {
        storeFile = file(keystore)
        storePassword = System.getenv("YAN_ANDROID_KEYSTORE_PASSWORD")
        keyAlias = System.getenv("YAN_ANDROID_KEY_ALIAS")
        keyPassword = System.getenv("YAN_ANDROID_KEY_PASSWORD")
    }
    buildTypes {
        // 传 -PyanDevSuffix=.uidev 可以和正在用的 App 并存，调试时不碰真实配对
        configureEach { (findProperty("yanDevSuffix") as String?)?.let { applicationIdSuffix = it } }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (keystore != null) signingConfig = signingConfigs.getByName("release")
        }
    }
    buildFeatures { compose = true; buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    packaging { resources.excludes += setOf("META-INF/versions/9/OSGI-INF/MANIFEST.MF", "META-INF/{AL2.0,LGPL2.1}") }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-process:2.11.1")
    implementation("androidx.core:core-ktx:1.20.0")
    implementation("androidx.core:core-splashscreen:1.2.0")
    implementation("androidx.window:window:1.5.1")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    implementation("org.bouncycastle:bcprov-jdk18on:1.87")
    implementation("org.commonmark:commonmark:0.33.0")
    implementation("org.commonmark:commonmark-ext-gfm-tables:0.33.0")
    implementation("org.commonmark:commonmark-ext-gfm-strikethrough:0.33.0")
    implementation("org.commonmark:commonmark-ext-autolink:0.33.0")
    implementation("org.commonmark:commonmark-ext-task-list-items:0.33.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("com.google.zxing:core:3.5.4")
    testImplementation("junit:junit:4.13.2")
}

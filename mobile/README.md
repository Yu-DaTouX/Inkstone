# 砚手机版（安卓 / iOS）

用 [Capacitor](https://capacitorjs.com) 把网页版（`src/web-remote`，构建到 `out/remote-web`）套成手机 App。界面和功能跟浏览器里的网页版是同一套代码。

## 拿安装包

GitHub Actions 的「Mobile packages」流程会打两个包，在那次运行页面底部的 Artifacts 里下载：

- `yan-android`：APK，传到安卓手机上直接装（需要允许"安装未知来源应用"）。
- `yan-ios`：没签名的 ipa。在电脑上用 [Sideloadly](https://sideloadly.io) 或 AltStore，登录自己的 Apple ID 签名后装到 iPhone / iPad。免费 Apple ID 签的包 7 天后要重签；手机上要打开"开发者模式"。

改了 `mobile/`、`src/web-remote/` 的 PR 会自动打包；也可以在 Actions 页面手动运行。

装好后打开 App，把电脑端「设置 → 设备连接」里的配对链接粘贴进去配对。

## 安卓正式签名（可选）

没配签名时打的是 debug 包：每次打包签名都不一样，装新版前要先卸载旧版（会丢掉配对）。想让新版直接覆盖安装，生成一个自己的签名文件，放进仓库 Secrets：

```
keytool -genkeypair -v -keystore yan-release.jks -alias yan -keyalg RSA -keysize 4096 -validity 10000
```

然后在仓库 Settings → Secrets and variables → Actions 里加四项：

| 名称 | 内容 |
| --- | --- |
| `YAN_ANDROID_KEYSTORE_BASE64` | `yan-release.jks` 的 base64（PowerShell：`[Convert]::ToBase64String([IO.File]::ReadAllBytes("yan-release.jks"))`） |
| `YAN_ANDROID_KEYSTORE_PASSWORD` | 生成时设的 keystore 密码 |
| `YAN_ANDROID_KEY_ALIAS` | `yan` |
| `YAN_ANDROID_KEY_PASSWORD` | 生成时设的 key 密码 |

`yan-release.jks` 自己保管好，不要提交进仓库。丢了以后新版就没法覆盖安装。

## 本地构建

需要 Node 24。安卓还要 JDK 21 和 Android SDK，iOS 要 Mac 上的 Xcode 26。

```
npm run build:remote-web        # 仓库根目录
cd mobile && npm ci
npx cap sync                    # 把 out/remote-web 拷进两个原生工程
npx cap open android            # 或 npx cap open ios
```

图标和启动图由 `tools/make-icons.py` 从 `build/icon.png` 生成，换图标后重跑一次。

## 已知限制

- App 里还没有后台提醒（原生推送没接），需要锁屏提醒时暂时用手机浏览器里的网页版开启。
- 手机相机扫电脑端二维码会在浏览器里打开网页版，不会跳进 App；App 里请粘贴配对链接。
- Tailscale / Radmin 直连（`ws://`）在 iOS 上还没在真机上验证过；走公网中继不受影响。
- `appId` 是 `com.yudatoux.yan.mobile`，安卓页面地址是 `http://localhost`。这两项改了会让已配对的设备丢失配对。

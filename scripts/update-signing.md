# 自动更新签名

砚的安装包没有付费代码签名证书，所以自动更新另外用一把 Ed25519 密钥签名：

- 公钥写在 `src/main/update-public-keys.ts`，随程序一起发布。
- 私钥只放在你自己的电脑上，默认是 `~/.inkstone-release/update-signing-key.pem`。不要提交、不要上传、不要放进 CI。
- 程序下载完更新后，会从同一个发布页取 `<安装包名>.sig`，核对版本号、文件名和安装包的 SHA-512。对不上就拒绝安装，只提示从发布页手动下载。
- 通过校验后先问用户：现在重启安装、退出时安装，或以后再说。不再默认在退出时悄悄安装。

## 第一次：生成密钥（只做一次）

```bash
node scripts/update-signing.mjs keygen
```

- 私钥写到 `~/.inkstone-release/update-signing-key.pem`，公钥追加进 `src/main/update-public-keys.ts`。
- 想给私钥加密码，先设置环境变量 `INKSTONE_UPDATE_KEY_PASSPHRASE`，签名时也要设置同一个。
- 把私钥备份到安全的地方（比如密码管理器或加密 U 盘）。弄丢了它，已安装的砚就收不到后续自动更新，只能手动下载新版。
- 提交 `src/main/update-public-keys.ts`。

公钥列表为空时，`scripts/release-assets.mjs` 会直接报错，防止发出一个以后再也收不到自动更新的版本。

## 每次发版：签名

在 `node scripts/release-assets.mjs release/public` 之后：

```bash
node scripts/update-signing.mjs sign release/public
```

- 它核对安装包和 `latest.yml` 的 SHA-512，生成 `Inkstone-<版本>-win-1-setup.exe.sig`，再用仓库里的公钥校验一遍。
- 把这个 `.sig` 和安装包、`latest.yml` 一起上传到 `v<版本>` 的发布页。
- 用云端打包（`release-windows.yml` 的 `cloud_package`）时，先把草稿里的安装包和 `latest.yml` 下载到一个文件夹，在本机签名，再用 `gh release upload v<版本> <文件夹>/*.sig` 补上。

只想检查：`node scripts/update-signing.mjs verify release/public`。

## 老版本怎么过渡

- 0.19.x 及更早的版本没有这段校验，会照旧安装下一个版本，不会被卡住。
- 第一个带校验的版本必须已经内置公钥，否则装了它的人之后再也收不到自动更新。按上面的顺序先 keygen、提交公钥，再打包发布。
- 从那个版本起，每次发布都要上传 `.sig`。漏传时用户会看到「签名校验没有通过」，补传后在设置 → 关于里点重新下载即可。

## 换密钥

1. 用 `--key` 生成新的密钥：`node scripts/update-signing.mjs keygen --key ~/.inkstone-release/update-signing-key-2.pem`，公钥会追加到列表里，旧公钥保留。
2. 发一版用旧私钥签名的更新，让大家装上同时认新旧两把公钥的版本。
3. 之后的版本改用新私钥签名，再在某一版里删掉旧公钥。

// 砚自动更新的签名公钥（Ed25519，SPKI DER 的 base64）。只放公钥，私钥永远不进仓库或 CI。
// 用 `node scripts/update-signing.mjs keygen` 在你自己的电脑上生成密钥对，它会把公钥追加到这里。
// 列表为空时，这一版拒绝安装任何自动下载的更新，只能从发布页手动下载安装；所以第一个带签名校验的版本发布前必须先填好。
// 换密钥时先把新公钥加进来、发一版用旧私钥签名的更新，之后的版本再改用新私钥签名。
export const UPDATE_PUBLIC_KEYS: readonly string[] = [
  'MCowBQYDK2VwAyEAY000rAogvYLR3dnTn8Lzx4Z1bnP3RZ6OtER7X25d+To='
]

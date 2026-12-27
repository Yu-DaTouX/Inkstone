import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { androidVersionCode } from './app-version.mjs'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version
// 没有内置更新签名公钥的版本会拒绝之后所有自动更新，装了它的人只能手动下载新版；所以发布前必须先放好公钥
const publicKeys = /UPDATE_PUBLIC_KEYS[^=]*=\s*\[([\s\S]*?)\]/.exec(readFileSync('src/main/update-public-keys.ts', 'utf8'))?.[1]?.match(/'[A-Za-z0-9+/=]+'/g) ?? []
if (publicKeys.length === 0 && process.env.YAN_ALLOW_UNSIGNED_UPDATES !== '1') {
  throw new Error('src/main/update-public-keys.ts 里还没有更新签名公钥：先运行 node scripts/update-signing.mjs keygen 并提交公钥（步骤见 scripts/update-signing.mjs 开头的说明）')
}
const source = process.env.YAN_RELEASE_SOURCE ?? 'release'
const out = process.argv[2] ?? join(source, 'public')
if (existsSync(out)) throw new Error(`输出目录已存在：${out}`)
mkdirSync(out, { recursive: true })

const pairs = [
  [`砚-${version}-setup.exe`, `Inkstone-${version}-win-1-setup.exe`],
  [`砚-${version}-setup.exe.blockmap`, `Inkstone-${version}-win-1-setup.exe.blockmap`],
  [`砚-${version}-portable.exe`, `Inkstone-${version}-win-2-portable.exe`]
]
for (const [from, to] of pairs) {
  if (!existsSync(join(source, from))) throw new Error(`缺少打包产物：${join(source, from)}`)
  copyFileSync(join(source, from), join(out, to))
}

const hash = (file, algorithm, encoding) => createHash(algorithm).update(readFileSync(file)).digest(encoding)
const setupName = pairs[0][1]
const setup = join(out, setupName)
const latestRaw = readFileSync(join(source, 'latest.yml'), 'utf8')
const oldUrl = /url: (.+)/.exec(latestRaw)?.[1]?.trim()
if (!oldUrl) throw new Error('latest.yml 里没有 url')
const latest = latestRaw.split(oldUrl).join(setupName)
if (!latest.includes(`version: ${version}`)) throw new Error(`latest.yml 的版本不是 ${version}`)
writeFileSync(join(out, 'latest.yml'), latest)
const latestSha512 = /^sha512: (.+)$/m.exec(latest)?.[1]?.trim()
const latestSize = Number(/size: (\d+)/.exec(latest)?.[1])
if (hash(setup, 'sha512', 'base64') !== latestSha512 || statSync(setup).size !== latestSize) throw new Error('latest.yml 的 sha512 或大小与安装包不一致')

// 安卓 App：本机用正式签名打的 release APK 也放进发布页（文件名与 README 一致）。
// 默认取 gradle assembleRelease 的产物，YAN_RELEASE_APK 可指定别的路径；云端打包没有签名密钥，用 YAN_RELEASE_SKIP_APK=1 跳过
const apkName = `Inkstone-mobile-${version}.apk`
const apkSource = process.env.YAN_RELEASE_APK?.trim() || join('android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
const withApk = process.env.YAN_RELEASE_SKIP_APK !== '1'
if (withApk) {
  if (!existsSync(apkSource)) throw new Error(`缺少签名 APK：${apkSource}（在 android 设好 YAN_ANDROID_KEYSTORE 等环境变量后运行 gradlew assembleRelease；只发 Windows 包时设 YAN_RELEASE_SKIP_APK=1）`)
  if (/(?:-debug|-unsigned)\.apk$/i.test(apkSource)) throw new Error(`不是正式签名的 APK：${apkSource}`)
  // gradle 会在 APK 旁写 output-metadata.json；yanVersionName 漏传时会打出 0.0.0-dev 的包，改名后无法从文件名看出
  const metadataPath = join(dirname(apkSource), 'output-metadata.json')
  if (!existsSync(metadataPath)) throw new Error(`缺少 ${metadataPath}，无法核对 APK 版本（用 gradlew assembleRelease -PyanVersionName=${version} 重新打包）`)
  let elements
  try { elements = JSON.parse(readFileSync(metadataPath, 'utf8')).elements } catch { elements = undefined }
  const element = Array.isArray(elements) ? elements.find((item) => item?.outputFile === basename(apkSource)) ?? (elements.length === 1 ? elements[0] : undefined) : undefined
  if (typeof element?.versionName !== 'string') throw new Error(`${metadataPath} 里没有 ${basename(apkSource)} 的 versionName`)
  if (element.versionName !== version) throw new Error(`APK 版本 ${element.versionName} 与 package.json 的 ${version} 不一致：${apkSource}`)
  // versionCode 偏小时手机会拒绝覆盖安装，偏大则以后的版本都装不上
  const versionCode = androidVersionCode(version)
  if (element.versionCode !== versionCode) throw new Error(`APK 的 versionCode 是 ${element.versionCode}，应为 ${versionCode}（-PyanVersionCode=${versionCode}）：${apkSource}`)
  // 只看 v2 签名块（以魔数结尾，魔数前 8 字节是块长）：调试密钥的证书带 CN=Android Debug，装新版时会和正式签名冲突
  const apk = readFileSync(apkSource)
  const magic = apk.lastIndexOf('APK Sig Block 42')
  const blockSize = magic >= 8 ? Number(apk.readBigUInt64LE(magic - 8)) : -1
  const blockStart = magic + 16 - blockSize - 8
  if (magic < 8 || blockStart < 0) throw new Error(`APK 没有 v2 签名：${apkSource}`)
  if (apk.subarray(blockStart, magic).includes('Android Debug')) throw new Error(`APK 用的是调试密钥签名：${apkSource}`)
  copyFileSync(apkSource, join(out, apkName))
}

const names = [...pairs.map(([, to]) => to), ...(withApk ? [apkName] : []), 'latest.yml']
const assets = names.map((name) => ({ name, size: statSync(join(out, name)).size, sha256: hash(join(out, name), 'sha256', 'hex') }))
writeFileSync(join(out, 'SHA256SUMS.txt'), assets.map((asset) => `${asset.sha256}  ${asset.name}`).join('\n') + '\n')
console.log(JSON.stringify({ version, out, assets }, null, 2))

import { spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const mobile = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(mobile, '..')
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: mobile, shell: false, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} 失败（${result.status}）`)
}

function sdkDir() {
  if (process.env.ANDROID_HOME) return process.env.ANDROID_HOME
  const file = join(mobile, 'android', 'local.properties')
  const match = existsSync(file) ? readFileSync(file, 'utf8').match(/^sdk\.dir=(.+)$/m) : null
  if (!match) throw new Error('找不到 Android SDK：设置 ANDROID_HOME，或在 android/local.properties 写 sdk.dir')
  return match[1].trim().replace(/\\\\/g, '\\').replace(/\\:/g, ':')
}

const signingFile = process.env.INKSTONE_SIGNING || join(homedir(), '.inkstone-signing', 'keystore.properties')
const releaseSigned = existsSync(signingFile)
const allowDebugSigning = process.env.INKSTONE_ALLOW_DEBUG_SIGNING === '1'
if (!releaseSigned && !allowDebugSigning) {
  console.error(`没有找到正式签名配置（${signingFile}），不打正式包。\n设 INKSTONE_SIGNING 指向 keystore.properties；只在本机安装验证时，可设 INKSTONE_ALLOW_DEBUG_SIGNING=1 改用调试密钥签名（文件名带 debug-signed，不能公开发布）。`)
  process.exit(1)
}
const sdk = sdkDir()
const env = { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk }
const node = process.execPath
run(node, ['scripts/sync-brand.mjs'])
run(node, ['scripts/sync-terminal.mjs'])
if (process.env.INKSTONE_PREBUILT_ASSETS !== '1') {
  run(node, ['../node_modules/electron/cli.js', 'scripts/build-launcher-icons.mjs'])
  run(node, ['../node_modules/electron/cli.js', 'scripts/build-bot-sprites.mjs'])
}
if (process.platform === 'win32') run('cmd.exe', ['/c', join(mobile, 'android', 'gradlew.bat'), 'assembleRelease', '--console=plain'], { cwd: join(mobile, 'android'), env })
else run('sh', ['./gradlew', 'assembleRelease', '--console=plain'], { cwd: join(mobile, 'android'), env })

const apk = join(mobile, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
const version = JSON.parse(readFileSync(join(mobile, 'package.json'), 'utf8')).version
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const outDir = join(root, 'release', `apk-${version}-${commit}`)
mkdirSync(outDir, { recursive: true })
const name = releaseSigned ? `Inkstone-mobile-${version}.apk` : `Inkstone-mobile-${version}-debug-signed.apk`
copyFileSync(apk, join(outDir, name))
const sha = createHash('sha256').update(readFileSync(apk)).digest('hex')
writeFileSync(join(outDir, 'SHA256.txt'), `${sha} *${name}\n`)
console.log(`\nAPK：${join(outDir, name)}\nSHA-256：${sha}\n${releaseSigned ? '已用正式签名密钥签名（' + signingFile + '）。' : '按 INKSTONE_ALLOW_DEBUG_SIGNING=1 用调试密钥签名，只供本机安装验证，不是公开发布包。'}`)

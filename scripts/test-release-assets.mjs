import './lib/test-isolate.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

const VERSION = '2026.101.1010'
const VERSION_CODE = 601011010
const APK = `Inkstone-mobile-${VERSION}.apk`
const DEFAULT_APK = 'android/app/build/outputs/apk/release/app-release.apk'

await runSuite(import.meta.url, async (ok) => {
  await withTestDir('inkstone-release-assets-', async (root) => {
    const put = async (name, contents) => {
      const file = join(root, name)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    await mkdir(join(root, 'scripts'), { recursive: true })
    await copyFile('scripts/release-assets.mjs', join(root, 'scripts', 'release-assets.mjs'))
    await copyFile('scripts/app-version.mjs', join(root, 'scripts', 'app-version.mjs'))
    await put('src/shared/app-version.ts', await readFile('src/shared/app-version.ts'))
    await put('package.json', JSON.stringify({ version: VERSION, type: 'module' }))
    await put('src/main/update-public-keys.ts', "export const UPDATE_PUBLIC_KEYS: readonly string[] = ['QUJDRA==']\n")
    const setup = Buffer.from('setup-bytes')
    await put(`release/砚-${VERSION}-setup.exe`, setup)
    await put(`release/砚-${VERSION}-setup.exe.blockmap`, 'blockmap')
    await put(`release/砚-${VERSION}-portable.exe`, 'portable')
    const sha512 = createHash('sha512').update(setup).digest('base64')
    await put('release/latest.yml', `version: ${VERSION}\nfiles:\n  - url: 砚-${VERSION}-setup.exe\n    sha512: ${sha512}\n    size: ${setup.length}\npath: 砚-${VERSION}-setup.exe\nsha512: ${sha512}\n`)

    // 签名块：[块长][内容][块长][魔数]，块长不含最前面那 8 字节
    const sigBlock = (cert) => {
      const body = Buffer.from(cert)
      const size = Buffer.alloc(8)
      size.writeBigUInt64LE(BigInt(body.length + 8 + 16))
      return Buffer.concat([size, body, size, Buffer.from('APK Sig Block 42')])
    }
    const zip = Buffer.from('PK\u0003\u0004 classes.dex assets/strings: Android Debug ')
    const signed = Buffer.concat([zip, sigBlock('CN=Inkstone Release'), Buffer.from('PK\u0001\u0002 central')])
    const run = (out, env = {}) => spawnSync(process.execPath, ['scripts/release-assets.mjs', out], {
      cwd: root, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, YAN_RELEASE_APK: '', YAN_RELEASE_SKIP_APK: '', ...env }
    })
    const sums = async (out) => (await readFile(join(root, out, 'SHA256SUMS.txt'), 'utf8')).trim().split('\n')

    const meta = (versions, versionCode = VERSION_CODE) => JSON.stringify({ elements: Object.entries(versions).map(([outputFile, versionName]) => ({ outputFile, versionName, versionCode })) })
    const missing = run('out-missing')
    ok(missing.status !== 0 && missing.stderr.includes('缺少签名 APK'), '没有签名 APK 时拒绝整理，提示怎么打包或显式跳过', missing.stderr.slice(-200))

    await put(DEFAULT_APK, signed)
    const noMeta = run('out-nometa')
    ok(noMeta.status !== 0 && noMeta.stderr.includes('output-metadata.json'), 'APK 旁没有 output-metadata.json 时拒绝，无法核对版本', noMeta.stderr.slice(-200))
    await put(join(dirname(DEFAULT_APK), 'output-metadata.json'), meta({ 'app-release.apk': '0.0.0-dev' }))
    const wrong = run('out-wrong')
    ok(wrong.status !== 0 && wrong.stderr.includes('0.0.0-dev') && wrong.stderr.includes(VERSION), 'APK versionName 与 package.json 不一致时拒绝', wrong.stderr.slice(-200))
    await put(join(dirname(DEFAULT_APK), 'output-metadata.json'), meta({ 'app-release.apk': VERSION }, 2008))
    const wrongCode = run('out-wrong-code')
    ok(wrongCode.status !== 0 && wrongCode.stderr.includes(`-PyanVersionCode=${VERSION_CODE}`), 'APK versionCode 不对时拒绝，并给出正确的值', wrongCode.stderr.slice(-200))
    await put(join(dirname(DEFAULT_APK), 'output-metadata.json'), meta({ 'app-release.apk': VERSION }))
    const done = run('out-ok')
    ok(done.status === 0, '默认取 gradle assembleRelease 的产物；签名块外的同样字样不算调试签名', done.stderr.slice(-300))
    const copied = await readFile(join(root, 'out-ok', APK))
    ok(copied.equals(signed), `APK 改名为 ${APK} 放进发布目录`)
    const lines = await sums('out-ok')
    ok(lines.includes(`${createHash('sha256').update(signed).digest('hex')}  ${APK}`) && lines.length === 5, 'SHA256SUMS 里有 APK 那一行', lines.join(' | '))

    await put('custom/output-metadata.json', meta({ 'inkstone.apk': VERSION, 'debug-key.apk': VERSION, 'plain.apk': VERSION }))
    await put('custom/inkstone.apk', signed)
    const custom = run('out-custom', { YAN_RELEASE_APK: 'custom/inkstone.apk' })
    ok(custom.status === 0 && (await readdir(join(root, 'out-custom'))).includes(APK), 'YAN_RELEASE_APK 可指定别的 APK 路径', custom.stderr.slice(-200))

    await put('custom/debug-key.apk', Buffer.concat([zip, sigBlock('CN=Android Debug,O=Android,C=US'), Buffer.from('PK\u0001\u0002 central')]))
    const debugKey = run('out-debug', { YAN_RELEASE_APK: 'custom/debug-key.apk' })
    ok(debugKey.status !== 0 && debugKey.stderr.includes('调试密钥'), '调试密钥签的 APK 拒绝上传')

    await put('custom/app-debug.apk', signed)
    const debugName = run('out-debug-name', { YAN_RELEASE_APK: 'custom/app-debug.apk' })
    ok(debugName.status !== 0 && debugName.stderr.includes('不是正式签名'), 'debug 构建的文件名直接拒绝')

    await put('custom/plain.apk', Buffer.from('PK\u0003\u0004 classes.dex'))
    const unsigned = run('out-unsigned', { YAN_RELEASE_APK: 'custom/plain.apk' })
    ok(unsigned.status !== 0 && unsigned.stderr.includes('没有 v2 签名'), '没有 v2 签名块的 APK 拒绝上传')

    const skipped = run('out-skip', { YAN_RELEASE_APK: 'custom/none.apk', YAN_RELEASE_SKIP_APK: '1' })
    const skippedFiles = await readdir(join(root, 'out-skip'))
    ok(skipped.status === 0 && !skippedFiles.includes(APK) && (await sums('out-skip')).length === 4, '云端打包设 YAN_RELEASE_SKIP_APK=1 时只整理 Windows 包', skipped.stderr.slice(-200))
  })
})

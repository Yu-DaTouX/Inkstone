import './lib/test-isolate.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { importTestBundle } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const { tarCommand, avdMissingImage } = await importTestBundle({
    stdin: { contents: `export { tarCommand, avdMissingImage } from './src/main/android/android-paths'`, resolveDir: process.cwd(), loader: 'ts' }
  })

  // 解压工具：Windows 上不能走 PATH 里排在前面的 Git GNU tar（把 C:\ 当远程主机、不认 zip）
  const system = join('C:\\Windows', 'System32', 'tar.exe')
  ok(tarCommand('win32', { SystemRoot: 'C:\\Windows' }, (path) => path === system) === system, 'Windows 优先用 System32 里的 tar.exe')
  ok(tarCommand('win32', { SystemRoot: 'D:\\WinNT' }, (path) => path === join('D:\\WinNT', 'System32', 'tar.exe')) === join('D:\\WinNT', 'System32', 'tar.exe'), '系统目录不在 C: 时按 SystemRoot 找')
  ok(tarCommand('win32', { SystemRoot: 'C:\\Windows' }, () => false) === 'tar', 'Windows 上没有系统 tar 时回退到 PATH 里的 tar')
  ok(tarCommand('linux', {}, () => true) === 'tar' && tarCommand('darwin', {}, () => true) === 'tar', '其他系统直接用 tar')

  await withTestDir('inkstone-android-avd-', async (root) => {
    const sdk = join(root, 'sdk')
    const home = join(root, 'avd')
    const avdDir = join(home, 'Fixture.avd')
    await mkdir(avdDir, { recursive: true })
    await writeFile(join(home, 'Fixture.ini'), `avd.ini.encoding=UTF-8\npath=${avdDir}\ntarget=android-36\n`, 'utf8')
    await writeFile(join(avdDir, 'config.ini'), 'hw.lcd.width=1080\nimage.sysdir.1=system-images/android-36/google_apis/x86_64/\n', 'utf8')

    const image = join(sdk, 'system-images', 'android-36', 'google_apis', 'x86_64')
    ok(avdMissingImage('Fixture', sdk, home) === image, '系统镜像目录是空的：报出缺的目录')
    await mkdir(image, { recursive: true })
    await writeFile(join(image, 'system.img'), 'x')
    ok(avdMissingImage('Fixture', sdk, home) === null, '镜像装好后不再报缺')
    ok(avdMissingImage('NoSuchAvd', sdk, home) === null, '读不出 AVD 配置时不下结论，交给 emulator 自己报错')
  })
})

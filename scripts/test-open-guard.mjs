import { runSuite } from './lib/test-suite.mjs'

export async function runOpenGuardTests(ok, { openBlockedByName, openBlockReason, executableOpenKind }) {
  for (const ext of ['exe', 'ps1', 'lnk', 'bat', 'msi', 'py', 'js', 'sh']) {
    ok(openBlockedByName('C:/tmp/x.' + ext) === false, '放行 .' + ext)
  }
  ok(openBlockedByName('C:/tmp/report.pdf') === false, '放行普通文档')
  ok(openBlockedByName('C:/tmp/notes') === false, '放行没有扩展名的路径')
  ok(openBlockedByName('C:/tmp/folder/') === false, '放行目录路径')
  ok(openBlockReason('C:/tmp/notes.txt:evil.exe') === 'alternate-stream', '拦截备用数据流写法')
  ok(openBlockReason('C:/tmp/invoice' + String.fromCharCode(0x202e) + 'fdp.exe') === 'unsafe-name', '拦截带双向控制字符的文件名')
  ok(openBlockReason('C:/tmp/photo.png') === null, '放行图片')

  const file = { directory: false, platform: 'win32' }
  for (const ext of ['exe', 'EXE', 'bat', 'cmd', 'ps1', 'msi', 'vbs', 'js', 'jse', 'wsf', 'hta', 'lnk', 'url', 'scr', 'com', 'reg', 'jar', 'py', 'sh', 'command', 'pkg', 'dmg', 'desktop', 'AppImage', 'chm', 'iso', 'IMG', 'vhd', 'vhdx', 'xll', 'library-ms', 'webloc', 'fileloc', 'inetloc']) {
    ok(executableOpenKind('C:/tmp/x.' + ext, file) === 'extension', '运行前确认 .' + ext)
  }
  ok(executableOpenKind('C:/tmp/setup.exe.', file) === 'extension', '末尾带点的 .exe 也要确认')
  ok(executableOpenKind('C:/tmp/setup.exe  ', file) === 'extension', '末尾带空格的 .exe 也要确认')
  ok(executableOpenKind('C:\\tmp\\setup.exe', file) === 'extension', '反斜杠路径也能认出 .exe')
  for (const name of ['report.pdf', 'chart.png', 'notes.md', 'data.csv', 'deck.pptx', 'page.html', 'clip.mp4', 'notes', 'archive.zip', 'exe', '.exe']) {
    ok(executableOpenKind('C:/tmp/' + name, file) === null, '不打扰：' + name)
  }
  ok(executableOpenKind('/Users/me/Tools/Evil.app', { directory: true, platform: 'darwin' }) === 'extension', 'macOS 的 .app 文件夹要确认')
  ok(executableOpenKind('/Users/me/Tools/Evil.app/', { directory: true, platform: 'darwin' }) === 'extension', '带斜杠的 .app 文件夹也要确认')
  ok(executableOpenKind('/Users/me/out', { directory: true, platform: 'darwin' }) === null, '普通文件夹不打扰')
  ok(executableOpenKind('/home/me/out/run-me', { directory: false, mode: 0o100755, platform: 'linux' }) === 'exec-bit', '有执行权限的无扩展名文件要确认')
  ok(executableOpenKind('/home/me/out/notes', { directory: false, mode: 0o100644, platform: 'darwin' }) === null, '没有执行权限的普通文件不打扰')
  ok(executableOpenKind('C:/tmp/notes', { directory: false, mode: 0o100755, platform: 'win32' }) === null, 'Windows 不看执行权限位')
}

await runSuite(import.meta.url, async (ok, compile) => {
  await runOpenGuardTests(ok, await compile('src/main/open-guard.ts'))
})

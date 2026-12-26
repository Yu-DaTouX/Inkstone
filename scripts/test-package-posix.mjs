import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  for (const platform of ['linux', 'win32']) {
    const { validatePackageSource } = await compile('src/main/packages.ts', {
      electron: true, define: { 'process.platform': JSON.stringify(platform) }
    })
    ok((validatePackageSource('/home/me/pkg') === null) === (platform === 'linux'), '仅 POSIX 入口接受单斜杠绝对包路径：' + platform)
    for (const path of ['//server/share', '/', '/home/me/bad name', '--option']) {
      ok(validatePackageSource(path) !== null, '不扩展其他来源格式：' + path)
    }
  }
})

import './lib/test-isolate.mjs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withTestDir } from './lib/test-env.mjs'
import { runSuite } from './lib/test-suite.mjs'
import { checkPackage } from './lib/package-size.mjs'

await runSuite(import.meta.url, async (ok) => {
  await withTestDir('inkstone-package-size-', async (root) => {
    const write = async (path, content) => {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), content)
    }
    const fonts = 'resources/app.asar.unpacked/out/renderer/assets'
    const check = () => checkPackage(root, { languages: ['zh-CN', 'en-US'], budget: { resources: 4000, fonts: 1000, duplicate: 300 } })
    await write('locales/zh-CN.pak', 'x')
    await write('locales/en-US.pak', 'x')
    await write(`${fonts}/noto-A1.woff2`, Buffer.alloc(400, 1))
    await write('resources/remote-web/assets/index.css', '@font-face{src:url(./noto-A1.woff2)}')
    await write('resources/app.asar', Buffer.alloc(900, 2))
    ok(check().broken.length === 0 && check().oversized.length === 0, '正常的包通过')

    await write('locales/ja.pak', 'x')
    ok(check().oversized.some((line) => line.includes('ja.pak')), '多出来的语言包能发现')
    await rm(join(root, 'locales/ja.pak'))

    await write('resources/remote-web/assets/noto-A1.woff2', Buffer.alloc(400, 1))
    ok(check().oversized.some((line) => line.includes('装了 2 份')), '同一个文件装两份能发现')
    await rm(join(root, 'resources/remote-web/assets/noto-A1.woff2'))

    await write(`${fonts}/full-B2.woff2`, Buffer.alloc(700, 3))
    ok(check().oversized.some((line) => line.startsWith('字体共')), '字体超过上限能发现')
    await rm(join(root, `${fonts}/full-B2.woff2`))

    await write('resources/extra.bin', Buffer.alloc(3000, 4))
    ok(check().oversized.some((line) => line.startsWith('资源共')), '资源超过上限能发现')
    await rm(join(root, 'resources/extra.bin'))

    await rm(join(root, `${fonts}/noto-A1.woff2`))
    ok(check().broken.length === 1, '手机网页版引用的字体没进包时报缺件，不只是体积问题')
  })

  const builder = await readFile('electron-builder.yml', 'utf8')
  ok(/^electronLanguages: \[zh-CN, zh-TW, en-US, en-GB\]$/m.test(builder), '只带中英文的 Chromium 语言包')
  ok(/^afterPack: scripts\/package-size-after-pack\.cjs$/m.test(builder), '每次打包后都核对体积')
})

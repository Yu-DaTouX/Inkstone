import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = join(root, 'node_modules/unbash')
const out = join(root, 'resources/pi-extensions/generated/unbash.mjs')
const { version } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
const license = readFileSync(join(pkg, 'LICENSE'), 'utf8').trim()

// 守卫在 pi 子进程里直接加载，那里没有砚的 node_modules，所以打成一个文件随扩展分发
const result = await build({
  stdin: { contents: "export { forEachChild, parse } from 'unbash'", resolveDir: root },
  bundle: true, format: 'esm', platform: 'neutral', target: 'node20', minifySyntax: true, minifyWhitespace: true, legalComments: 'none', write: false,
  banner: { js: `/*! unbash ${version}（scripts/gen-unbash.mjs 生成，勿手改）\n${license}\n*/` }
})
const code = result.outputFiles[0].text
if (process.argv.includes('--check')) {
  if (readFileSync(out, 'utf8').replace(/\r\n/g, '\n') !== code) { console.error('unbash.mjs 与 node_modules/unbash 不一致，运行 node scripts/gen-unbash.mjs'); process.exit(1) }
} else {
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, code)
}
console.log(`unbash ${version} · ${(code.length / 1024).toFixed(0)} KB`)

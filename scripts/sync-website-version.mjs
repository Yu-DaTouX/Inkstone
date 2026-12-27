// 官网的版本号兜底写在 HTML 里（GitHub 接口取不到最新发布时显示它）。npm version 时自动改成 package.json 的版本。
// 用法：node scripts/sync-website-version.mjs [--check]
import { readFileSync, writeFileSync } from 'node:fs'
import { displayVersion } from '../src/shared/app-version.ts'

const shown = displayVersion(JSON.parse(readFileSync('package.json', 'utf8')).version)
const version = /^V/.test(shown) ? shown : `v${shown}`
const file = 'website/index.html'
const html = readFileSync(file, 'utf8')
const pattern = /(<span\b[^>]*\bdata-version\b[^>]*>)v[^<]*(<\/span>)/gi
const found = [...html.matchAll(pattern)]
if (found.length === 0) throw new Error(`${file} 里找不到 data-version`)
const next = html.replace(pattern, `$1${version}$2`)
if (process.argv.includes('--check')) {
  if (next !== html) {
    console.error(`${file} 的版本兜底不是 ${version}：运行 node scripts/sync-website-version.mjs`)
    process.exit(1)
  }
  console.log(`官网版本兜底与 package.json 一致（${version}，${found.length} 处）`)
} else {
  if (next !== html) writeFileSync(file, next)
  console.log(`官网版本兜底：${version}（${found.length} 处）`)
}

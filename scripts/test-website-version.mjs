import './lib/test-isolate.mjs'
import { readFileSync } from 'node:fs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const version = `v${JSON.parse(readFileSync('package.json', 'utf8')).version}`
  const html = readFileSync('website/index.html', 'utf8')
  const shown = [...html.matchAll(/<span\b[^>]*\bdata-version\b[^>]*>([^<]*)<\/span>/g)].map((m) => m[1])
  ok(shown.length >= 2 && shown.every((value) => value === version), `官网版本兜底与 package.json 一致（${version}）`, shown)
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  ok(/sync-website-version/.test(pkg.scripts.version ?? ''), 'npm version 时自动同步官网版本号')
  const readme = readFileSync('README.md', 'utf8')
  ok(!/portable-fast\.zip/.test(readme), 'README 不再提发布页上没有的便携压缩包')
  const site = readFileSync('website/index.html', 'utf8') + readFileSync('website/main.js', 'utf8')
  ok(!/Android 客户端配对电脑后|Pair the Android client/.test(site), '官网手机段与 README 一致：先说浏览器扫码，App 在测试')
})

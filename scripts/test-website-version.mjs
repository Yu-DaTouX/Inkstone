import './lib/test-isolate.mjs'
import { readFileSync } from 'node:fs'
import { displayVersion } from '../src/shared/app-version.ts'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const display = displayVersion(JSON.parse(readFileSync('package.json', 'utf8')).version)
  const version = /^V/.test(display) ? display : `v${display}`
  const html = readFileSync('website/index.html', 'utf8')
  const shown = [...html.matchAll(/<span\b[^>]*\bdata-version\b[^>]*>([^<]*)<\/span>/g)].map((m) => m[1])
  ok(shown.length >= 2 && shown.every((value) => value === version), `官网版本兜底与 package.json 一致（${version}）`, shown)
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  ok(/sync-website-version/.test(pkg.scripts.version ?? ''), 'npm version 时自动同步官网版本号')
})

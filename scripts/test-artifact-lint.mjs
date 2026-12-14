#!/usr/bin/env node
import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bundleTest } from './lib/test-bundle.mjs'

const root = process.cwd()
const workDir = join(root, '.tmp', 'artifact-lint', 'unit')
await rm(workDir, { recursive: true, force: true })
await mkdir(workDir, { recursive: true })

const outDir = join(workDir, 'out')
await bundleTest({
  entryPoints: ['src/main/artifact-lint.ts', 'src/main/artifact-preview-command.ts'],
  outdir: outDir,
  outbase: 'src',
  logLevel: 'silent'
})
const { lintArtifactHtml, formatArtifactLint } = await import(pathToFileURL(join(outDir, 'main', 'artifact-lint.js')).href)
const { runArtifactPreview } = await import(pathToFileURL(join(outDir, 'main', 'artifact-preview-command.js')).href)

let checks = 0
const ids = (html) => lintArtifactHtml(html).map((finding) => finding.id)
const has = (html, id, label) => {
  assert.ok(ids(html).includes(id), `${label}（实际：${ids(html).join(', ') || '无'}）`)
  checks++
}
const lacks = (html, id, label) => {
  assert.ok(!ids(html).includes(id), `${label}（实际：${ids(html).join(', ')}）`)
  checks++
}
const page = (style, body = '') => `<!doctype html><html><head><style>${style}</style></head><body>${body}</body></html>`

const clean = page(
  '.hero{background:linear-gradient(135deg,#6366f1,#ec4899)}.card{border-left:4px solid #3b82f6;border-radius:12px}.tag{text-transform:uppercase}',
  '<h3>🚀 演示</h3><p>10× faster · Lorem ipsum</p><a href="https://example.com/">链接</a><svg xmlns="http://www.w3.org/2000/svg"></svg>'
)
assert.deepEqual(lintArtifactHtml(clean), [], '不拦截颜色、渐变、emoji、圆角边框、文案或大小写等审美写法')
checks++

has(page('', '<img src="https://images.unsplash.com/x.jpg">'), 'external-resource', '拦截网络图片')
has(page('@import url("https://fonts.googleapis.com/css2?family=Inter");'), 'external-resource', '拦截网络字体')
has(page('', '<script src="//cdn.jsdelivr.net/npm/gsap"></script>'), 'external-resource', '拦截协议相对 CDN 脚本')
lacks(page('.bg{background:url(data:image/png;base64,iVBORw0KGgo=)}', '<img src="data:image/png;base64,AAAA"><img src="logo.png">'), 'external-resource', '放行 data: 与本地相对路径')
lacks(page('<!-- <img src="https://example.com/a.png"> -->'), 'external-resource', 'HTML 注释不查')

const bigBase64 = 'A'.repeat(3_000_000)
const started = Date.now()
lintArtifactHtml(page(`.bg{background:url(data:image/png;base64,${bigBase64})}`, `<img src="data:image/png;base64,${bigBase64}">`))
assert.ok(Date.now() - started < 2000, `3MB 内联图片 2 秒内查完（${Date.now() - started}ms）`)
checks++

const lines = formatArtifactLint(lintArtifactHtml(page('', '<img src="https://example.com/a.png">')))
assert.ok(lines[0].startsWith('[必须改] external-resource'), '外链问题标为必须改')
checks++

const htmlPath = join(workDir, 'ext.html')
await writeFile(htmlPath, page('', '<img src="https://example.com/a.png">'))
const fakePreview = async () => ({ shots: [{ scheme: 'light', viewport: 'desktop', path: 'a.png', horizontalOverflow: false }], consoleErrors: [] })
const withLint = await runArtifactPreview(fakePreview, 'ext.html', workDir)
assert.equal(withLint.summary.lint.length, 1, '预览摘要带外链检查结果')
assert.ok(withLint.summary.lint[0].includes('external-resource'), 'lint 写明规则 id')
assert.ok(String(withLint.summary.note).includes('外部网络资源'), '有发现时说明外链会被沙箱拦截')
assert.equal(withLint.data.lint[0].level, 'must', 'data 里保留结构化发现')
checks += 4

const cleanPath = join(workDir, 'clean.html')
await writeFile(cleanPath, clean)
const noLint = await runArtifactPreview(fakePreview, cleanPath, workDir)
assert.deepEqual(noLint.summary.lint, [], '无外链页面 lint 为空')
assert.ok(!String(noLint.summary.note).includes('lint 仅检查'), '无发现时不追加 lint 说明')
checks += 2

const videoPreview = async () => ({
  shots: [],
  consoleErrors: [],
  video: { compositionId: 'demo', width: 1920, height: 1080, duration: 4, timelineReady: true, screenWidth: 1280, screenHeight: 720, sheetPath: 's.png', samples: [] }
})
const videoLint = await runArtifactPreview(videoPreview, 'ext.html', workDir)
assert.equal(videoLint.summary.lint.length, 1, '视频合成也保留外链检查')
checks++

console.log(`artifact lint: ${checks} checks passed`)

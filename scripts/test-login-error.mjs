import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const dir = await mkdtemp(join(tmpdir(), 'login-error-'))
const entry = join(dir, 'entry.ts')
const root = process.cwd().split('\\').join('/')
await writeFile(entry, `
export { describeLoginFailure, loginFailureKind } from '${root}/src/renderer/src/features/settings/models/login-error'
export { modelsText } from '${root}/src/renderer/src/features/settings/models/models-text'
`)
const result = await build({
  entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
  // models-text 只用到 i18n 的 hook，测试里换成空实现
  plugins: [{ name: 'stub-i18n', setup(b) { b.onResolve({ filter: /i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const useI18n = () => ({ lang: "zh-CN" })', loader: 'js' })) } }]
})
const file = join(dir, 'bundle.mjs')
await writeFile(file, result.outputFiles[0].text)
const lib = await import(pathToFileURL(file).href)

const kinds = {
  '网络请求失败：fetch failed': 'network',
  'Network request failed: fetch failed': 'network',
  '登录失败：fetch failed': 'network',
  '登录失败：getaddrinfo ENOTFOUND ghe.example': 'network',
  '登录超时（5 分钟未完成）': 'timeout',
  'Sign-in timed out (not completed in 5 minutes)': 'timeout',
  '本地端口 1455 被占用（可能上一次登录还没结束，或 pi 的 TUI 正在登录）。稍后重试，或退回终端跑 pi → /login。': 'port',
  'Cannot listen on local callback port 1455: EACCES': 'port',
  '写入 auth.json 失败': 'save',
  '登录成功，但写入凭证失败：EPERM': 'save',
  '当前 pi 版本里找不到这个服务的登录模块；可以在终端运行 pi，再输入 /login': 'unsupported',
  '打不开浏览器：spawn xdg-open ENOENT': 'browser',
  'access_denied: user cancelled': 'denied',
  '已有一个登录正在进行，请先完成或取消它': 'busy',
  'state 不匹配，已拒绝这个回调': 'other',
  '换取 token 失败（HTTP 403）': 'other',
  '已取消登录': 'cancelled'
}
for (const [raw, kind] of Object.entries(kinds)) assert.equal(lib.loginFailureKind(raw), kind, raw)

const zh = (key) => lib.modelsText('zh-CN', key)
const state = lib.describeLoginFailure('state 不匹配，已拒绝这个回调', zh)
assert.equal(state.kind, 'fail')
assert.doesNotMatch(state.text, /state|token|auth\.json|pi\b/, '用户看到的文案不带开发者术语')
assert.equal(state.detail, 'state 不匹配，已拒绝这个回调', '原文留在详情里')
assert.equal(state.network, undefined)

const net = lib.describeLoginFailure('登录失败：fetch failed', zh)
assert.equal(net.network, true, '网络类失败给网络设置')
assert.equal(lib.describeLoginFailure('登录超时（5 分钟未完成）', zh).network, true, '超时也给网络设置')

const cancelled = lib.describeLoginFailure('已取消登录', zh)
assert.equal(cancelled.kind, 'info', '主动取消不算失败')
assert.equal(cancelled.detail, undefined)
assert.equal(lib.describeLoginFailure(undefined, zh).detail, undefined, '没有原文就不出详情')
assert.equal(lib.describeLoginFailure('已有一个登录正在进行，请先完成或取消它', zh).detail, undefined, '本来就是人话的不重复放详情')

for (const key of ['loginNetwork', 'loginTimeout', 'loginPortBusy', 'loginNotSaved', 'loginUnsupported', 'loginGeneric']) {
  assert.doesNotMatch(zh(key), /\bpi\b|auth\.json|token|_API_KEY/, key)
  assert.doesNotMatch(lib.modelsText('en-US', key), /\bpi\b|auth\.json|token|_API_KEY/, key)
}
console.log('login-error ok')

import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

const { electronUserAgentHeader, identifyAppRequests, pageLanguages } = await importTestBundle({ entryPoints: ['src/main/net-identity.ts'] })

const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/1 Electron/1 Safari/537.36'
let current = BROWSER
const session = { getUserAgent: () => current, setUserAgent: (value) => { current = value } }
let created
assert.deepEqual(electronUserAgentHeader(), {}, '还没改默认标识时不额外带请求头')
identifyAppRequests({ getVersion: () => '1.2.3', on: (name, fn) => { assert.equal(name, 'web-contents-created'); created = fn } }, session)
assert.equal(current, 'Inkstone/1.2.3', '主进程请求标明 Inkstone，不带浏览器标识')

const contents = (owner) => ({ session: owner, ua: undefined, setUserAgent(value) { this.ua = value } })
const own = contents(session)
created({}, own)
assert.equal(own.ua, BROWSER, '默认会话的窗口保留原标识')
const other = contents({})
created({}, other)
assert.equal(other.ua, undefined, '其他分区（内置浏览器等）不受影响')
assert.deepEqual(electronUserAgentHeader(), { 'User-Agent': BROWSER }, '需要沿用 Electron 标识的请求能取到原值')

assert.equal(pageLanguages('en-US', ['ja-JP', 'ja-JP', 'en-US']), 'ja-JP,en-US', '没带语言包的系统：网页仍按系统语言请求')
assert.equal(pageLanguages('zh-CN', ['zh-CN', 'en-US']), undefined, '中文系统不动')
assert.equal(pageLanguages('en-GB', ['en-AU', 'zh-CN']), undefined, '英文系统不动')
assert.equal(pageLanguages('en-US', ['zh-CN', 'en-US']), undefined, '英文界面、首选语言是中文的系统也不动')
assert.equal(pageLanguages('en-US', []), undefined, '取不到系统语言时不动')
console.log('net-identity ok')

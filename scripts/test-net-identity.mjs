import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

const { electronUserAgentHeader, identifyAppRequests } = await importTestBundle({ entryPoints: ['src/main/net-identity.ts'] })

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
console.log('net-identity ok')

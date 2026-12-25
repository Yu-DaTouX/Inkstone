import { runSuite, sleep } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'

function memoryStore(initial = []) {
  let saved = [...initial]
  return {
    get saved() { return saved },
    store: { load: async () => [...saved], save: (list) => { saved = [...list] } }
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const site = await compile('src/main/preview-site-access.ts')
  const { createPreviewSiteGate } = await compile('src/main/preview-site-gate.ts')

  // normalizeSiteOrigin & isForbiddenOrigin
  assert.equal(site.normalizeSiteOrigin('https://WWW.Example.com./path?q=1'), 'https://example.com')
  assert.equal(site.normalizeSiteOrigin('http://www.dev:8080/'), 'http://www.dev:8080')
  assert.equal(site.normalizeSiteOrigin('http://localhost:5173/app'), 'http://localhost:5173')
  assert.equal(site.normalizeSiteOrigin('https://example.com:443/'), 'https://example.com')
  assert.equal(site.normalizeSiteOrigin('http://[::ffff:127.0.0.1]:3000/'), 'http://127.0.0.1:3000')
  for (const bad of ['file:///C:/x.html', 'javascript:alert(1)', 'not a url']) assert.equal(site.normalizeSiteOrigin(bad), null)
  for (const url of [
    'http://169.254.169.254/latest/meta-data', 'http://2852039166/', 'http://0xa9fea9fe/',
    'http://[::ffff:169.254.169.254]/', 'http://metadata.google.internal/computeMetadata/v1/',
    'http://100.100.100.200/', 'http://0.0.0.0:8080/', 'http://[::]/', 'http://[fe80::1]/', 'http://169.254.1.2/'
  ]) {
    const origin = site.normalizeSiteOrigin(url)
    assert.ok(origin && site.isForbiddenOrigin(origin), url)
  }
  ok(!site.isForbiddenOrigin('http://127.0.0.1:3000') && !site.isForbiddenOrigin('https://example.com'), 'origin 归一化与私网/元数据禁止名单正确')

  // allowedSiteList / addAllowedSite / removeAllowedSite
  assert.deepEqual(site.allowedSiteList(['https://example.com', 'https://example.com/', 'ftp://x', 'https://169.254.169.254/']), ['https://example.com'])
  assert.deepEqual(site.allowedSiteList(['http://localhost:5173']), ['http://localhost:5173'])
  assert.deepEqual(site.allowedSiteList(undefined), [])
  assert.equal(site.allowedSiteList(Array.from({ length: site.MAX_ALLOWED_SITES + 20 }, (_, i) => `https://s${i}.test`)).length, site.MAX_ALLOWED_SITES)
  assert.deepEqual(site.addAllowedSite([], 'example.com'), { result: 'ok', list: ['https://example.com'], origin: 'https://example.com' })
  assert.equal(site.addAllowedSite([], 'http://localhost:3000/dev').origin, 'http://localhost:3000')
  for (const bad of ['', 'not a site', 'javascript:alert(1)', 'file:///C:/x.html']) assert.equal(site.addAllowedSite([], bad).result, 'invalid')
  assert.equal(site.addAllowedSite([], 'metadata.google.internal').result, 'blocked')
  assert.equal(site.addAllowedSite(['https://example.com'], 'https://www.example.com/').result, 'exists')
  assert.equal(site.addAllowedSite(Array.from({ length: site.MAX_ALLOWED_SITES }, (_, i) => `https://s${i}.test`), 'https://extra.test').result, 'unavailable')
  assert.deepEqual(site.removeAllowedSite(['https://example.com', 'https://other.test'], 'https://example.com/'), { removed: true, list: ['https://other.test'], origin: 'https://example.com' })
  assert.equal(site.removeAllowedSite(['https://example.com'], 'https://absent.test').removed, false)
  ok(true, 'allowedSiteList/add/remove 校验与上限正确')

  // PreviewSiteAccess (in-memory & persisted)
  {
    const access = new site.PreviewSiteAccess(undefined, 2)
    assert.deepEqual(access.decide('s1', 'https://example.com/a'), { decision: 'ask', origin: 'https://example.com' })
    assert.equal(access.record('s1', 'https://www.example.com/b', true), 'allow')
    assert.equal(access.decide('s2', 'https://example.com/c').decision, 'allow')
    assert.equal(access.record('s1', 'https://evil.test', false), 'deny')
    assert.equal(access.decide('s1', 'https://evil.test/x').decision, 'ask')
    assert.equal(access.record('s1', 'https://evil.test', true), 'allow')
    assert.equal(access.record('s1', 'http://169.254.169.254/', true), 'forbidden')
    assert.equal(access.decide('s1', 'ftp://x').decision, 'invalid')
    access.record('s1', 'https://third.test', true)
    assert.equal(access.decide('s1', 'https://third.test').decision, 'ask')
  }
  {
    const memory = memoryStore(['https://saved.test'])
    const access = new site.PreviewSiteAccess(memory.store, 3)
    assert.deepEqual(access.sites(), [])
    assert.equal(access.decide('s1', 'https://saved.test/a').decision, 'ask')
    await access.ready()
    assert.deepEqual(access.sites(), ['https://saved.test'])
    assert.equal(access.decide('s1', 'https://saved.test/a').decision, 'allow')
    assert.equal(access.record('s1', 'https://fresh.test/', true), 'allow')
    assert.deepEqual(memory.saved, ['https://saved.test', 'https://fresh.test'])
    assert.equal(access.record('s2', 'https://declined.test/', false), 'deny')
    assert.equal(access.decide('s2', 'https://declined.test/x').decision, 'ask')
    assert.equal(memory.saved.includes('https://declined.test'), false)
    assert.equal(access.add('fourth.test').result, 'ok')
    assert.equal(access.add('fourth.test').result, 'exists')
    assert.equal(access.add('metadata.google.internal').result, 'blocked')
    assert.equal(access.add('fifth.test').result, 'unavailable')
    assert.deepEqual(access.remove('https://fresh.test'), { removed: true, list: ['https://saved.test', 'https://fourth.test'] })
    assert.deepEqual(access.clear(), [])
    assert.deepEqual(memory.saved, [])

    const failing = new site.PreviewSiteAccess({ load: async () => { throw new Error('x') }, save: () => undefined })
    await failing.ready()
    assert.equal(failing.record('s1', 'https://example.com', true), 'allow')

    const cappedMemory = memoryStore(['https://full0.test', 'https://full1.test'])
    const capped = new site.PreviewSiteAccess(cappedMemory.store, 2)
    await capped.ready()
    assert.equal(capped.record('s1', 'https://extra.test/', true), 'deny')
    assert.equal(capped.record('s1', 'https://full0.test/page', true), 'allow')
  }
  ok(true, 'PreviewSiteAccess 内存/持久化/上限/加载容错正确')

  // createPreviewSiteGate
  {
    const asks = []
    let answer = true
    const memory = memoryStore()
    const gate = createPreviewSiteGate({ confirm: async (origin, url) => { asks.push([origin, url]); return answer }, store: memory.store })
    assert.equal(gate.peek('chat', 'https://peek.test/'), 'ask')
    assert.equal(await gate.check('chat', 'https://peek.test/page'), 'allow')
    assert.deepEqual(asks, [['https://peek.test', 'https://peek.test/page']])
    assert.equal(await gate.check('other', 'https://peek.test/other'), 'allow')
    assert.equal(asks.length, 1)
    answer = false
    assert.equal(await gate.check('chat', 'https://denied.test/'), 'deny')
    assert.equal(gate.peek('other', 'https://denied.test/'), 'ask')
    assert.equal(await gate.check('chat', 'http://169.254.169.254/'), 'forbidden')
    assert.equal(await gate.check('chat', 'file:///x'), 'invalid')
    assert.equal(asks.length, 2)
    answer = true
    assert.equal(await gate.check('chat', 'https://denied.test/'), 'allow')
    gate.removeSite('https://denied.test')
    assert.equal(gate.peek('chat', 'https://denied.test/'), 'ask')
    assert.equal(gate.addSite('added.test').result, 'ok')
    assert.equal(gate.removeSite('https://added.test').removed, true)
    assert.deepEqual(gate.clearSites(), [])
    assert.deepEqual(memory.saved, [])

    let release = () => {}
    const slowAsks = []
    let slowAnswer = true
    const slow = createPreviewSiteGate({
      confirm: async (origin) => {
        slowAsks.push(origin)
        if (release) await new Promise((resolve) => { release = resolve })
        return slowAnswer
      }
    })
    const first = slow.check('s1', 'https://slow.test/')
    const second = slow.check('s1', 'https://slow.test/x')
    await sleep(10)
    assert.equal(slowAsks.length, 1)
    release()
    assert.deepEqual(await Promise.all([first, second]), ['allow', 'allow'])
    slow.removeSite('https://slow.test')
    slowAnswer = false
    const d1 = slow.check('s1', 'https://slow.test/'), d2 = slow.check('s1', 'https://slow.test/again')
    await sleep(10)
    assert.equal(slowAsks.length, 2)
    release()
    assert.deepEqual(await Promise.all([d1, d2]), ['deny', 'deny'])
    slowAnswer = true; release = null
    assert.equal(await slow.check('s1', 'https://slow.test/'), 'allow')
    assert.equal(slowAsks.length, 3)

    const broken = createPreviewSiteGate({ confirm: async () => { throw new Error('x') } })
    assert.equal(await broken.check('s1', 'https://err.test/'), 'deny')
  }
  ok(true, 'createPreviewSiteGate 询问合并、拒绝重试、增删清空与异常兜底正确')
})

import { runSuite, sleep } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import ts from 'typescript'

await runSuite(import.meta.url, async (ok, compile, { compileInline }) => {
  // 1. Observer linkHref
  {
    const { linkHref } = await compile('src/main/browser/Observer.ts')
    const page = 'https://github.com/notifications?query=is%3Aunread'
    ok(linkHref('/o/r/actions/runs/1/job/2#step:7:17', undefined, page) === '/o/r/actions/runs/1/job/2#step:7:17', '同站链接只写路径并保留锚点')
    ok(linkHref('job/3', 'https://github.com/o/r/actions/runs/1/', page) === '/o/r/actions/runs/1/job/3', '相对地址按所在框架解析')
    ok(linkHref('https://user:pw@example.com/a?q=1', undefined, page) === 'https://example.com/a?q=1', '外站写全地址并去掉账号密码')
    ok(linkHref('/login?token=abc&next=/x&access_key=k', undefined, page) === '/login?token=%E2%80%A2&next=%2Fx&access_key=%E2%80%A2', '像凭据的查询参数值被遮住')
    ok(linkHref('javascript:void(0)', undefined, page) === undefined && linkHref('', undefined, page) === undefined, '脚本链接和空地址不显示')
    ok(linkHref('mailto:a@b.c', undefined, page) === 'mailto:a@b.c', '邮件链接原样显示')
    const long = linkHref(`/${'x'.repeat(200)}`, undefined, page)
    ok(long.length === 91 && long.endsWith('…'), '过长地址截断')
  }

  // 2. observation-format
  {
    const { diffObservations, filterElements, textMatches, elementLine, ITEM_LIMIT } = await compile('src/main/browser/observation-format.ts')
    const el = (ref, role, name, extra = {}) => ({ ref, role, name, box: [0, 0, 10, 10], ...extra })
    const page = (elements, extra = {}) => ({ url: 'https://example.com/', title: 'Example', text: 'Hello\nWorld', elements, ...extra })

    ok(elementLine(el('e3', 'textbox', 'Name', { value: 'Ann', disabled: true })) === 'e3 textbox "Name" ="Ann" disabled', '元素行：短 ref、角色、名称、值与禁用')
    ok(elementLine(el('e4', 'link', 'x'.repeat(90))).length < 80, '元素行：长名称截断')
    ok(ITEM_LIMIT === 80, '默认清单上限仍是 80 行')
    ok(elementLine(el('e5', 'link', 'checks', { href: '/o/r/actions/runs/1/job/2' })) === 'e5 link "checks" → /o/r/actions/runs/1/job/2', '元素行：链接带地址')
    ok(filterElements([el('e6', 'link', 'checks', { href: '/a/job/9' }), el('e7', 'link', 'checks', { href: '/a/workflow' })], { find: '/job/' }).map((e) => e.ref).join() === 'e6', '--find 也匹配链接地址')

    const list = [el('e1', 'button', 'Save'), el('e2', 'link', 'Help', { offscreen: true }), el('e3', 'textbox', 'Search', { value: 'alpha' })]
    ok(filterElements(list, {}).map((e) => e.ref).join() === 'e1,e3', '默认只列视口内元素')
    ok(filterElements(list, { all: true }).length === 3, '--all 含视口外')
    ok(filterElements(list, { find: 'help' }).map((e) => e.ref).join() === 'e2', '--find 按名称找，含视口外、不分大小写')
    ok(filterElements(list, { find: 'ALPHA' }).map((e) => e.ref).join() === 'e3', '--find 也匹配当前值')
    ok(filterElements(list, { role: 'button' }).map((e) => e.ref).join() === 'e1', '--role 按角色过滤')
    ok(filterElements(list, { scopeRefs: ['e2'] }).map((e) => e.ref).join() === 'e2', '--in 只列范围内元素')

    const hits = textMatches('abc Alpha def alpha', 'alpha', 5, 3)
    ok(hits.length === 2 && hits[0].offset === 4 && hits[1].offset === 14 && textMatches('abc', '  ', 5).length === 0, '正文查找返回全部位置且空词为空')

    const before = page([el('e1', 'button', 'Save'), el('e3', 'textbox', 'Search', { value: '' }), el('e5', 'link', 'Gone')])
    const after = page([el('e1', 'button', 'Save'), el('e3', 'textbox', 'Search', { value: 'alpha' }), el('e9', 'button', 'Undo')], { text: 'Hello\nWorld\nSaved 1 item' })
    const changes = diffObservations(before, after)
    ok(changes.includes('+ e9 button "Undo"') && changes.includes('- e5 link "Gone"') && changes.includes('~ e3 textbox "Search" ="alpha"') && changes.includes('+ 文本 "Saved 1 item"') && !changes.some((l) => l.startsWith('url')) && diffObservations(before, before).length === 0, '变化摘要完整且无变化为空')

    const nav = diffObservations(before, page([el('e20', 'link', 'Next')], { url: 'https://example.com/b', title: 'B' }))
    ok(nav[0] === 'url → https://example.com/b' && nav[1] === 'title → "B"' && nav.some((l) => l.startsWith('文档已更换')) && nav.includes('+ e20 link "Next"') && !nav.some((l) => l.startsWith('- ')), '换文档摘要正确')
    const capped = diffObservations(page([el('e1', 'button', 'x')]), page(Array.from({ length: 40 }, (_, i) => el(`e${i + 100}`, 'button', `B${i}`))))
    ok(capped.length <= 16 && /另有/.test(capped.at(-1)), '变化摘要有上限')
    ok(diffObservations(page([el('e1', 'button', 'x'), el('e2', 'button', 'far', { offscreen: true })]), page([el('e1', 'button', 'x')])).length === 0, '视口外元素不误报消失')
  }

  // 3. push-consumers browser state cap
  {
    const { withBrowserState } = await compile('src/renderer/src/state/push-consumers.ts', { packages: 'external' })
    const closed = (url) => ({ open: false, url, title: '', loading: false, canGoBack: false, canGoForward: false })
    let states = withBrowserState({}, 'keep-open', { ...closed('a'), open: true })
    for (let i = 0; i < 80; i++) states = withBrowserState(states, `s-${i}`, closed(String(i)))
    ok(Object.keys(states).length === 50 && states['keep-open']?.open === true && !states['s-0'] && states['s-79']?.url === '79', '会话浏览器状态最多保留 50 条且打开项不被淘汰')
    states = withBrowserState(states, 's-40', closed('again'))
    ok(Object.keys(states).at(-1) === 's-40', '更新过的会话排到最新')
  }

  // 4. tab-favicon
  {
    const { tabFaviconCandidates, decodeImageDataUrl, createTabFaviconLoader } = await compile('src/main/browser/tab-favicon.ts', { external: ['electron'] })
    const png = 'data:image/png;base64,cG5n'
    const image = (body = 'png', contentType = 'image/png') => ({ ok: true, contentType, body: new TextEncoder().encode(body) })
    const candidates = tabFaviconCandidates(['https://zh.wikipedia.org/static/favicon/wikipedia.ico', 'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<b>x</b>', 'https://zh.wikipedia.org/static/favicon/wikipedia.ico'], 'https://zh.wikipedia.org/wiki/Wikipedia')
    ok(candidates.length === 2 && candidates[0] === 'https://zh.wikipedia.org/static/favicon/wikipedia.ico' && candidates[1] === 'https://zh.wikipedia.org/favicon.ico', '图标候选去重、过滤协议并兜底 /favicon.ico')
    ok(tabFaviconCandidates([], 'about:blank').length === 0 && tabFaviconCandidates(['data:image/png;base64,cG5n'], 'http://localhost:5173/')[0] === 'data:image/png;base64,cG5n', '空白页无候选且保留图片 data:')
    ok(decodeImageDataUrl('data:image/svg+xml,%3Csvg%2F%3E')?.contentType === 'image/svg+xml' && decodeImageDataUrl('data:text/html;base64,PGI+') === null, 'data: 解码只放行图片')
    const calls = []
    const load = createTabFaviconLoader({ png: async (bytes) => (new TextDecoder().decode(bytes) === 'png' ? png : null) })
    const fetch = async (url) => {
      calls.push(url)
      if (url.endsWith('/missing.png')) return { ok: false, contentType: '', body: new Uint8Array() }
      if (url.endsWith('/page.html')) return image('<html>', 'text/html')
      return image()
    }
    ok((await load(['https://a.example/missing.png', 'https://a.example/page.html', 'https://a.example/favicon.ico'], fetch)) === png && calls.length === 3, '依次尝试候选并跳过失败/HTML')
    ok((await load(['https://a.example/favicon.ico'], fetch)) === png && calls.length === 3, '成功结果有缓存')
    await load(['https://a.example/missing.png'], fetch)
    ok(calls.filter((u) => u.endsWith('/missing.png')).length === 2, '失败不缓存')
    ok((await load(['data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E'], fetch))?.startsWith('data:image/svg+xml;base64,'), '内嵌 SVG 编码为 base64')
    ok((await load(['data:image/svg+xml,%3C!DOCTYPE%20svg%3E%3Csvg%2F%3E'], fetch)) === null, '拒绝带实体声明的 SVG')
    ok((await load(['https://a.example/huge.png'], async () => ({ ok: true, contentType: 'image/png', body: new Uint8Array(300 * 1024) }))) === null, '超过 256KB 的图标不用')
    const source = await readFile('src/main/browser.ts', 'utf8')
    const pane = await readFile('src/renderer/src/features/browser/BrowserPane.tsx', 'utf8')
    ok(source.includes("view.webContents.on('page-favicon-updated'") && /tabs: state\.tabs\?\.map\(\(\{ favicon: _favicon, \.\.\.tab \}\) => tab\)/.test(source) && pane.includes('src={tab.favicon ?? null}') && !pane.includes("'/favicon.ico'"), '主进程与渲染端图标接线正确')
  }

  // 5. browser-viewport
  {
    const { BROWSER_VIEWPORT_PRESETS, isBrowserViewport, viewportRect } = await compile('src/shared/browser-viewport.ts')
    const pane = { x: 20, y: 40, width: 500, height: 466 }
    const mobile = viewportRect(pane, 'mobile-wide')
    ok(mobile.scale === 0.5 && mobile.width === 215 && mobile.height === 466 && mobile.x === 163 && mobile.y === 40, '高屏设备按面板高度缩放并居中')
    for (const [name, preset] of Object.entries(BROWSER_VIEWPORT_PRESETS)) {
      const fit = viewportRect(pane, name)
      ok(isBrowserViewport(name) && fit.emulated.width === preset.width && fit.emulated.height === preset.height && fit.width <= pane.width && fit.height <= pane.height, `${name} 预设适配面板`)
    }
    const resp = viewportRect(pane, 'responsive')
    ok(resp.emulated === null && resp.x === pane.x && resp.y === pane.y && resp.width === pane.width && resp.height === pane.height && !['__proto__', 'constructor', 'unknown', null].some(isBrowserViewport), '自适应不缩放且拒绝未知预设')
  }

  // 6. browser-navigation + address-restore (shared single compile)
  {
    const m = await compile('src/shared/browser-navigation.ts', { platform: 'neutral' })
    ok(m.shouldSurfaceLoadError(-105, true) && !m.shouldSurfaceLoadError(-105, false) && !m.shouldSurfaceLoadError(m.ERR_ABORTED, true) && m.shouldSurfaceLoadError(-2, true), '导航错误过滤规则正确')
    const empty = { requested: null, restored: null }
    ok(m.addressField('https://a/', empty, 'a', '').dirty && m.addressField('', empty, 'a', null).draft === '', '地址编辑态与空白态正确')
    ok(m.failureUrl('https://x', 'https://y') === 'https://x' && m.failureUrl('', 'https://y') === 'https://y' && m.failureUrl(undefined, 'https://y') === 'https://y' && m.failureUrl('   ', 'https://y') === 'https://y', 'failureUrl 兜底正确')
    ok(m.addressTarget('localhost:5173') === 'http://localhost:5173' && m.addressTarget('example.com/a') === 'https://example.com/a' && m.addressTarget('https://x.dev') === 'https://x.dev', '网址规范化正确')
    ok(m.addressTarget('electron 文档') === 'https://www.bing.com/search?q=electron%20%E6%96%87%E6%A1%A3' && m.addressTarget('hello', 'baidu') === 'https://www.baidu.com/s?wd=hello' && m.addressTarget('hi', 'https://s.example/?k=%s') === 'https://s.example/?k=hi', '搜索引擎目标解析正确')
    ok(m.normalizeSearchEngine('bing') === undefined && m.normalizeSearchEngine('google') === 'google' && m.normalizeSearchEngine('javascript:%s') === undefined && m.normalizeSearchEngine('https://x/?q=') === undefined, '搜索引擎模板校验正确')

    const step = (memory, view) => m.nextAddressMemory(memory, { loading: false, shownUrl: '', tabId: 'a', failed: false, ...view })
    const slow = 'http://127.0.0.1:5423/slow-first-load'
    const dead = 'http://127.0.0.1:5424/'
    let mem = step(empty, { loading: true, shownUrl: slow })
    ok(mem.requested?.url === slow && mem.restored === null, '加载中记下请求网址')
    mem = step(mem, { shownUrl: slow })
    ok(mem.requested?.url === slow, '网址未清空时保留记录')
    mem = step(mem, { shownUrl: '' })
    ok(mem.restored?.url === slow && mem.requested === null && m.addressShown('', mem, 'a') === slow, '停止首次加载后补回网址')
    const restored = m.addressField('', mem, 'a', null)
    ok(restored.draft === slow && !restored.dirty, '恢复显示值不进入编辑态')
    const afterDead = step(mem, { loading: true, shownUrl: dead })
    ok(afterDead.restored === null && m.addressShown(dead, afterDead, 'a') === dead, '新加载清掉补回网址')
    const failed = step(afterDead, { shownUrl: '', failed: true })
    ok(failed.restored === null && m.addressShown('', failed, 'a') === '', '加载失败不补回旧网址')
    ok(m.addressShown('', mem, 'b') === '' && step(mem, { tabId: 'b' }).restored === null && step(mem, { shownUrl: 'https://example.com/' }).restored === null, '切标签或已提交时作废补回记录')
    const otherTab = step(step(empty, { loading: true, shownUrl: slow }), { tabId: 'b' })
    const committed = step(step(empty, { loading: true, shownUrl: slow }), { shownUrl: 'https://redirected.example/' })
    ok(!otherTab.restored && !otherTab.requested && !committed.requested && !committed.restored && !step(empty, { loading: true, shownUrl: '' }).requested, '换标签/重定向/空白页均不误补回')
    const navigated = m.addressField(dead, afterDead, 'a', null)
    const editing = m.addressField('', mem, 'a', 'typing')
    ok(navigated.draft === dead && !navigated.dirty && editing.dirty && editing.draft === 'typing', '恢复后跟随新导航且不覆盖编辑输入')
  }

  // 7. browser-visibility
  {
    const { OverlayBlockers, shouldShowBrowser } = await compile('src/renderer/src/state/browser-visibility.ts', { platform: 'neutral' })
    const base = { browserOpen: true, rightPanelOpen: true, activeBrowserSurface: true, overlayBlockers: 0 }
    ok(shouldShowBrowser(base) && !shouldShowBrowser({ ...base, browserOpen: false }) && !shouldShowBrowser({ ...base, rightPanelOpen: false }) && !shouldShowBrowser({ ...base, activeBrowserSurface: false }) && !shouldShowBrowser({ ...base, overlayBlockers: 1 }), '原生网页显隐四条件协调')
    const blockers = new OverlayBlockers()
    blockers.acquire('settings')
    blockers.acquire('settings')
    blockers.release('settings')
    ok(blockers.size === 1 && blockers.has('settings'), '嵌套 blocker 只释放一次不提前解除')
    blockers.release('settings')
    blockers.release('settings')
    ok(blockers.size === 0, '全部释放后解除且重复释放为 no-op')
    blockers.acquire('a'); blockers.acquire('b'); blockers.release('a')
    ok(blockers.has('b') && !blockers.has('a'), '独立 token 互不影响')
  }

  // 8. browser-wait
  {
    const { parseWaitCondition, waitSatisfied, describeWait, WAIT_TIMEOUT_MAX_MS, WAIT_TIMEOUT_MIN_MS, WAIT_TIMEOUT_DEFAULT_MS } = await compile('src/shared/browser-wait.ts', { platform: 'neutral' })
    const obs = (over = {}) => ({ url: 'https://example.com/a', text: '加载完成', elements: [{ ref: 'e1' }, { ref: 'e2' }], ...over })
    ok(!parseWaitCondition({}).ok && parseWaitCondition({}).code === 'missing_condition', '无条件拒绝')
    ok(!parseWaitCondition({ gone: true, text: 'x' }).ok && parseWaitCondition({ gone: true, text: 'x' }).code === 'missing_ref' && !parseWaitCondition({ gone: true }).ok, 'gone 缺 ref 拒绝')
    ok(parseWaitCondition({ ref: 'e1' }).condition.ref === 'e1' && parseWaitCondition({ text: '  完成  ' }).condition.text === '完成' && parseWaitCondition({ text: '   ', ref: 'e1' }).condition.text === undefined, 'ref/text 条件解析与 trim')
    ok(parseWaitCondition({ ref: 'e1' }).timeoutMs === WAIT_TIMEOUT_DEFAULT_MS && parseWaitCondition({ ref: 'e1', timeout: 1 }).timeoutMs === WAIT_TIMEOUT_MIN_MS && parseWaitCondition({ ref: 'e1', timeout: 10 * 60_000 }).timeoutMs === WAIT_TIMEOUT_MAX_MS && parseWaitCondition({ ref: 'e1', timeout: 'nope' }).timeoutMs === WAIT_TIMEOUT_DEFAULT_MS && parseWaitCondition({ ref: 'e1', 'timeout-ms': 3000 }).timeoutMs === 3000, 'timeout 边界钳制正确')
    ok(waitSatisfied({ ref: 'e1' }, obs()) && !waitSatisfied({ ref: 'e9' }, obs()) && !waitSatisfied({ ref: 'e1', gone: true }, obs()) && waitSatisfied({ ref: 'e9', gone: true }, obs()), 'ref/gone 条件判定')
    ok(waitSatisfied({ text: '加载' }, obs()) && !waitSatisfied({ text: '加载中' }, obs()) && waitSatisfied({ url: '/a' }, obs()) && !waitSatisfied({ url: '/b' }, obs()), 'text/url 条件判定')
    ok(waitSatisfied({ ref: 'e1', text: '加载完成' }, obs()) && !waitSatisfied({ ref: 'e1', text: '不存在' }, obs()) && waitSatisfied({ ref: 'e9', gone: true, text: '加载完成' }, obs()) && !waitSatisfied({ ref: 'e9', gone: true, text: '还在加载' }, obs()), '组合条件为且关系')
    const d = describeWait({ ref: 'e1', text: '完成', url: '/done' })
    ok(d.includes('e1') && d.includes('完成') && d.includes('/done') && d.includes('且') && describeWait({ ref: 'e1', gone: true }).includes('消失'), '等待描述完整')
  }

  // 9. local-server-groups + overlay
  {
    const groups = await compile('src/renderer/src/features/browser/local-server-groups.ts')
    const overlay = await compile('src/renderer/src/features/browser/overlay.ts')
    const split = groups.groupLocalServers([
      { host: '127.0.0.1', port: 5173, title: 'Vite' },
      { host: '0.0.0.0', port: 5522, processName: 'RGSUpdater' },
      { host: '0.0.0.0', port: 8080, title: 'Admin' },
      { host: '0.0.0.0', port: 3000, agentStarted: true }
    ])
    ok(split.main.map((s) => s.port).join() === '5173,8080,3000' && split.other.map((s) => s.port).join() === '5522', '本机服务分组正确')
    ok(groups.localServerMarkName({ title: ' Vite ', port: 1 }) === 'Vite' && groups.localServerMarkName({ processName: 'node', port: 1 }) === 'node' && groups.localServerMarkName({ port: 8273 }) === '8273', '服务名称回退正确')
    const viewport = { name: 'viewport', contains: (o) => o === viewport }
    const sheet = { name: 'sheet', contains: (o) => o === sheet || o === viewport }
    const menu = { name: 'menu', contains: (o) => o === menu }
    const far = { name: 'composer-menu', contains: (o) => o === far }
    ok(!overlay.blocksSurface([sheet], viewport) && overlay.blocksSurface([sheet, menu], viewport) && overlay.blocksSurface([sheet], null) && !overlay.blocksSurface([], viewport) && !overlay.blocksSurface([far], viewport, (o) => o === menu) && overlay.blocksSurface([far, menu], viewport, (o) => o === menu), '浮层遮挡判定正确')
  }

  // 10. NetworkTracker
  {
    const { NetworkTracker } = await compile('src/main/browser/NetworkTracker.ts', { platform: 'neutral' })
    const listeners = new Map()
    const cdp = {
      on(method, cb) { const set = listeners.get(method) ?? new Set(); listeners.set(method, set); set.add(cb); return () => set.delete(cb) },
      async send() { return {} }
    }
    const emit = (method, params, sessionId) => { for (const cb of listeners.get(method) ?? []) cb(params, sessionId) }
    const tracker = new NetworkTracker(cdp)
    await tracker.start()
    emit('Network.requestWillBeSent', { requestId: 'r1', type: 'Document', request: { url: 'https://user:secret@example.com/path?token=secret#private', method: 'get' } })
    emit('Network.responseReceived', { requestId: 'r1', type: 'Document', response: { status: 200, headers: { cookie: 'must never be copied' } } })
    emit('Network.loadingFinished', { requestId: 'r1' })
    emit('Network.requestWillBeSent', { requestId: 'r1', type: 'Fetch', request: { url: 'https://frame.example/private?id=secret', method: 'POST' } }, 'iframe-session')
    const cur = tracker.snapshot()
    ok(cur.entries.length === 2 && cur.entries[0].url === 'https://example.com/' && cur.entries[0].status === 200 && cur.entries[0].state === 'finished' && cur.entries[1].url === 'https://frame.example/' && cur.entries[1].state === 'pending', 'NetworkTracker 按 frame session 隔离并脱敏 URL')
    ok(!JSON.stringify(cur).includes('secret') && !JSON.stringify(cur).includes('cookie'), '快照不含 query secret 或 Cookie')
    for (let i = 0; i < 100; i++) emit('Network.requestWillBeSent', { requestId: `b-${i}`, type: 'Other', request: { url: `https://host-${i}.example.com/private`, method: 'GET' } })
    const bounded = tracker.snapshot()
    ok(bounded.entries.length === 80 && bounded.limit === 80 && bounded.entries.at(-1)?.url === 'https://host-99.example.com/', '网络账本有界保留最新 80 条')
    emit('Network.requestWillBeSent', { requestId: 'long', type: 'Document', request: { url: `https://example.com/${'x'.repeat(20_000)}?secret=hidden`, method: 'GET' } })
    ok(tracker.snapshot().entries.at(-1)?.url === 'https://example.com/', '超长 URL 仅保留 origin')
  }

  // 11. frame-origin boundary (AST extraction from browser.ts + decideRequestBoundary)
  {
    const source = await readFile('src/main/browser.ts', 'utf8')
    const ast = ts.createSourceFile('browser.ts', source, ts.ScriptTarget.Latest, true)
    const names = new Set(['requestFrame', 'frameUrl', 'initiator'])
    const statements = []
    const visit = (node) => {
      if (ts.isVariableStatement(node) && node.declarationList.declarations.some((d) => names.has(d.name.getText(ast)))) statements.push(node.getText(ast))
      ts.forEachChild(node, visit)
    }
    visit(ast)
    ok(statements.length === 3, '从 browser.ts 抽取出 3 条 initiator 语句')
    const code = ts.transpileModule(statements.join('\n') + '\nglobalThis.origin = initiator', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const { decideRequestBoundary: decide } = await compile('src/main/browser/network-boundary.ts')
    const owner = { committedUrl: 'https://remote.invalid/', openerUrl: 'https://opener.invalid/' }
    const cases = [
      [{ url: 'about:blank', parent: { url: 'http://127.0.0.1:39873/fixture' } }, 'subFrame', 'http://127.0.0.1:39873/fixture', 'allow', {}],
      [{ url: 'http://127.0.0.1:39873/target', parent: { url: 'https://remote.invalid/' } }, 'subFrame', 'https://remote.invalid/', 'block-private', {}],
      [{ url: 'http://127.0.0.1:39873/target' }, 'subFrame', '', 'block-private', {}],
      [undefined, 'subFrame', '', 'block-private', {}],
      [{ url: 'http://localhost:39873/child' }, 'xhr', 'http://localhost:39873/child', 'allow', {}],
      [{ url: 'https://remote.invalid/child', parent: { url: 'http://localhost:39873/' } }, 'xhr', 'https://remote.invalid/child', 'block-private', {}],
      [undefined, 'mainFrame', owner.committedUrl, 'block-private', {}],
      [undefined, 'mainFrame', owner.committedUrl, 'allow', { requestedByUs: true }],
      [{ url: 'about:blank', parent: { url: 'http://localhost:39873/' } }, 'subFrame', 'http://localhost:39873/', 'block-private', { targetHost: '169.254.169.254' }]
    ]
    for (const [frame, resourceType, expectedOrigin, expected, options] of cases) {
      const ctx = { details: { frame, resourceType }, owner }
      vm.runInNewContext(code, ctx)
      assert.equal(ctx.origin, expectedOrigin)
      assert.equal(decide({ targetHost: '127.0.0.1', initiatorUrl: ctx.origin, resourceType, requestedByUs: false, ...options }), expected)
    }
    ok(decide({ targetHost: '127.0.0.1', initiatorUrl: 'about:blank', resourceType: 'subFrame', requestedByUs: false }) === 'block-private', 'frame-origin 9 条边界 + 旧策略负对照通过')
  }

  // 12. host-guards (host-state + external-boundary)
  {
    const { ownedViewVisible, createStateFlush, decideExternalRequest } = await compileInline(
      "export { ownedViewVisible, createStateFlush } from './src/main/browser/host-state'\nexport { decideExternalRequest } from './src/main/browser/external-boundary'"
    )
    ok(ownedViewVisible('tab-a', 'tab-a', true) && !ownedViewVisible('tab-a', 'tab-b', true) && !ownedViewVisible('tab-a', 'tab-a', false) && !ownedViewVisible(null, 'tab-a', true), 'ownedViewVisible 判定正确')
    let runs = 0
    const flush = createStateFlush(() => { runs += 1 }, 20)
    flush.schedule(); flush.schedule(); flush.schedule()
    ok(runs === 0, '合并窗口内不立即播发')
    await sleep(60)
    ok(runs === 1, '连续多次 schedule 只播发一次')
    flush.schedule(); flush.cancel()
    await sleep(60)
    ok(runs === 1, 'cancel 后不再播发')
    const req = (over) => decideExternalRequest({ url: 'https://example.com/a', resourceType: 'Script', pageUrl: 'https://example.com/', requestedByUs: false, ...over })
    ok(req({}) === 'check-dns' && req({ url: 'http://127.0.0.1:8080/x' }) === 'block-private' && req({ url: 'http://169.254.169.254/latest' }) === 'block-private' && req({ url: 'http://127.0.0.1:8080/x', resourceType: 'Document', requestedByUs: true }) === 'allow' && req({ url: 'http://127.0.0.1:8080/x', pageUrl: 'http://localhost:5173/' }) === 'allow' && req({ url: 'chrome-extension://abc/x.js' }) === 'allow', '外部请求私网与本地开发边界判定正确')
  }

  // 13. SessionScope
  {
    const { SessionScope } = await compile('src/main/browser/session-scope.ts')
    const scope = new SessionScope()
    ok(scope.current() === undefined && scope.run('a', () => scope.current()) === 'a', 'SessionScope 基本读写')
    class FakeBrowser {
      constructor(s) { this.scope = s; this.ambient = 'workspace'; this.tabs = [] }
      get focus() { return this.scope.current() ?? this.ambient }
      async open(url) { const before = this.focus; await sleep(5); await sleep(5); this.tabs.push({ session: this.focus, url, before }); return this.focus }
      forSession(id) { this.ambient = id; return this.scope.bind(this, id) }
    }
    const browser = new FakeBrowser(scope)
    const [a, b] = await Promise.all([browser.forSession('A').open('https://agent.example/1'), browser.forSession('B').open('https://user.example/1')])
    ok(a === 'A' && b === 'B' && browser.tabs.every((t) => t.before === t.session) && browser.focus === 'B', '交错异步操作会话作用域严格隔离')
    const many = await Promise.all(Array.from({ length: 20 }, (_, i) => browser.forSession(i % 2 ? 'A' : 'B').open(`https://x.example/${i}`)))
    const bound = scope.bind({ n: 1, f() { return this.n } }, 'Z')
    ok(many.every((s, i) => s === (i % 2 ? 'A' : 'B')) && bound.n === 1 && bound.f() === 1, '20 次并发交错操作及属性/this 绑定均正确')
  }
})

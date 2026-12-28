#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { importTestOutput } from './lib/test-bundle.mjs'
import { createRequire } from 'node:module'

// 服务端渲染要求 useSyncExternalStore 带第三个参数，有的 hook（Antigravity 发现）只给了两个；
// 在任何 ESM 导入 react 之前补上，只影响本测试
const reactCjs = createRequire(import.meta.url)('react')
const syncStore = reactCjs.useSyncExternalStore
reactCjs.useSyncExternalStore = (subscribe, get, server) => syncStore(subscribe, get, server ?? get)
const { createElement } = await import('react')
const { renderToStaticMarkup } = await import('react-dom/server')

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const posix = (p) => p.replace(/\\/g, '/')
const out = []
const ok = (cond, label) => {
  if (!cond) throw new Error(label)
  out.push(label)
  console.log(`✓ ${label}`)
}

const storage = new Map()
const store = (k, v) => storage.set(String(k), String(v))
globalThis.localStorage = {
  getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
  setItem: (k, v) => store(k, v),
  removeItem: (k) => storage.delete(String(k)),
  clear: () => storage.clear(),
  key: () => null,
  length: 0
}
globalThis.window = globalThis
globalThis.HTMLElement = class HTMLElementStub {
  focus() {}
}
globalThis.screen = {
  width: 1440,
  height: 900,
  angle: 0,
  orientation: { angle: 0, addEventListener() {}, removeEventListener() {} }
}
globalThis.window.screen = globalThis.screen
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' })
globalThis.window.addEventListener = () => undefined
globalThis.window.removeEventListener = () => undefined
globalThis.document = {
  readyState: 'complete',
  addEventListener() {},
  removeEventListener() {},
  querySelectorAll: () => [],
  activeElement: null
}
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN', userAgent: 'Node.js', clipboard: {} }, configurable: true })

await mkdir(join(ROOT, '.tmp'), { recursive: true })
const dir = await mkdtemp(join(ROOT, '.tmp', 'u5b-approval-'))
try {
  const entry = join(dir, 'entry.ts')
  await writeFile(
    entry,
    `export { ApprovalCard } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/features/session/ApprovalCard.tsx')))}\n` +
      `export { useStore } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/state/store.ts')))}\n` +
      `export { I18nProvider } from ${JSON.stringify(posix(resolve(ROOT, 'src/renderer/src/i18n/index.tsx')))}\n`
  )
  const file = join(dir, 'bundle.mjs')
  const mod = await importTestOutput({
    entryPoints: [entry],
    outfile: file,
    logLevel: 'silent',
    jsx: 'automatic',
    loader: { '.json': 'json', '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/server', 'react-aria-components', 'react-aria', 'react-stately', '@react-aria/*', '@react-stately/*', '@react-types/*', '@phosphor-icons/react', '@base-ui/react', '@base-ui/react/*']
  })

  const request = (over = {}) => ({
    id: 'a1',
    kind: 'danger',
    tool: 'bash',
    title: 'Agent 想运行一条命令',
    detail: 'rm -rf build && git push --force origin main',
    reasons: ['Git 强制推送，会覆盖远端历史'],
    cwd: 'E:/work/my-website',
    canRemember: false,
    createdAt: Date.now(),
    ...over
  })

  const render = (approval) => {
    const initial = mod.useStore.getInitialState()
    initial.approvals = approval ? [approval] : []
    return renderToStaticMarkup(createElement(mod.I18nProvider, { lang: 'zh-CN' }, createElement(mod.ApprovalCard)))
  }

  const html = render(request())
  ok(!html.includes('v3-approval-read-hint'), '危险命令的审批卡不再要求读完才能批准')
  ok(!/data-testid="v3-approval-once"[^>]*disabled/.test(html), '危险命令的「允许这一次」直接可点')
  ok(html.includes('data-risk="high"'), 'Git 强制推送标为高危（边缘橙色）')
  ok(html.includes('data-testid="v3-approval-deny"') && !html.includes('v3-approval-feedback-open'), '审批卡底栏只有「拒绝」，理由在拒绝后原位填写，不再单独一个「说明理由」')
  ok(html.includes('data-testid="v3-approval-more"') && html.includes('data-split="1"'), '能放宽范围时「允许这一次」带下拉箭头，拼成分裂按钮')
  ok(!/data-testid="v3-approval-(session|batch|remember)"/.test(html), '其余范围收进下拉，不再平铺在底栏')
  const footButtons = (markup) => (markup.slice(markup.indexOf('v3-approval-foot')).match(/<button/g) ?? []).length
  ok(footButtons(html) === 3, '底栏只剩拒绝、允许这一次和下拉箭头三个按钮')
  ok(html.includes('data-armed="0"'), '刚出现的审批卡标记为未武装（400ms 防误触）')

  const safe = render(request({ kind: 'consent', tool: 'image', detail: 'image.local', title: 'Agent 想使用「image.local」', reasons: [] }))
  ok(safe.includes('data-risk="low"'), '普通能力授权标为低危')
  const single = render(request({ kind: 'consent', tool: 'image', detail: 'image.local', title: 'Agent 想使用「image.local」', reasons: [], sessionGrant: false }))
  ok(!single.includes('data-testid="v3-approval-more"') && !single.includes('data-split'), '没有可放宽的范围时只有「拒绝」和「允许这一次」，不画下拉箭头')

  const harmless = render(request({ kind: 'move', tool: 'session', reasons: [] }))
  ok(harmless.includes('data-risk="medium"'), '移动会话标为中等')
  const wipe = render(request({ reasons: ['删除关键位置（用户目录）：C:/Users/me'] }))
  ok(wipe.includes('data-risk="critical"'), '删除关键位置标为最高危（边缘红色）')
  ok(!harmless.includes('data-testid="v3-approval-more"'), '移动会话不能按会话放行，不画下拉箭头')
  const letter = render(request({ kind: 'message', tool: 'session', title: 'Agent 想给会话「修登录」发消息', detail: '接口改了', reasons: ['项目：网站'] }))
  ok(letter.includes('>发送<') && letter.includes('>不发<') && !letter.includes('允许这一次'), '给别的会话发消息：按钮是「发送」和「不发」')
  ok(letter.includes('data-testid="v3-approval-more"') && letter.includes('data-risk="medium"'), '发消息可放宽到本会话，标为中等')
  ok(!render(request({ kind: 'message', tool: 'session', reasons: [], sessionGrant: false })).includes('data-testid="v3-approval-more"'), '对方权限更宽时没有「本会话都允许」')
  const outside = render(request({ kind: 'outside', tool: 'write', detail: 'D:/notes/a.txt', reasons: ['写入项目之外的路径：D:/notes/a.txt'], rememberDirs: ['D:/notes'], canRemember: true }))
  ok(outside.includes('data-testid="v3-approval-more"') && footButtons(outside) === 3, '项目外写入有记住目录、此会话两种范围，底栏仍只有三个按钮')
} finally {
  await rm(dir, { recursive: true, force: true })
}

console.log(`审批卡危险程度、按钮组织与防误触：${out.length} 项通过`)

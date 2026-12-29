import { DOMParser } from 'linkedom'
import { loadRendererStore } from './lib/store-test-fixture.mjs'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runSuite } from './lib/test-suite.mjs'

const stubs = (map) => ({ name: 'stubs', setup(build) {
  build.onResolve({ filter: /.*/ }, (args) => args.path in map ? { path: args.path, namespace: 'stub' } : null)
  build.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: map[path] }))
} })

await runSuite(import.meta.url, async (ok, compile) => {
  const root = mkdtempSync(join(tmpdir(), 'inkstone-message-clipboard-'))
  const dir = join(root, 'attachments')
  mkdirSync(dir)
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
  const file = join(dir, `${'a'.repeat(40)}.png`)
  writeFileSync(file, png)
  writeFileSync(join(root, 'secret.png'), 'secret')
  const url = pathToFileURL(file).href
  const written = globalThis.__written = []
  try {
    const { copyMessage } = await compile('src/main/message-clipboard.ts', { plugins: [stubs({
      electron: `export class ClipboardItem { constructor(items) { this.items = items } }
        export const clipboard = { write: async (list) => { globalThis.__written.push(list[0].items) } }
        export const nativeImage = { createFromBuffer: () => ({ toPNG: () => Buffer.from('png') }) }`,
      './paths': `export const YAN_DIR = ${JSON.stringify(root)}`
    })] })

    const other = { mimeType: 'image/jpeg', data: Buffer.from([255, 216, 255, 9]).toString('base64') }
    const text = '看 @图1 <b>\n和 @图3'
    ok((await copyMessage(text, [{ mimeType: 'image/png', data: '', url }, { mimeType: 'image/png', data: '', url: pathToFileURL(join(root, 'secret.png')).href }, other])).ok, '图文一起写进剪贴板')
    ok(written[0]['text/plain'] === text, '纯文字原样保留')
    ok(!('image/png' in written[0]), '有文字时不放位图，别的软件仍粘出文字')
    ok(written[0]['text/html'].includes('&lt;b&gt;<br>') && !written[0]['text/html'].includes(Buffer.from('secret').toString('base64')), '文字转义，附件目录以外的图片不读')
    await copyMessage('', [other])
    ok(written[1]['image/png'] && !('text/plain' in written[1]), '只有图片时另放一张位图')
    ok(!(await copyMessage('', [{ url: 'file:///C:/none.png' }])).ok && written.length === 2, '图片全都读不到时报失败，不清空剪贴板')

    await copyMessage('看 @图1', [{ url: 'file:///C:/none.png' }])
    globalThis.DOMParser = DOMParser
    const state = globalThis.__store = { attachments: [], addAttachments: (list) => { state.attachments = [...state.attachments, ...list] } }
    const { parseMessageClipboard, attachMessageImages, loadMessageImages } = await compile('src/renderer/src/state/message-images.ts', { plugins: [stubs({
      './store': 'export const useStore = { getState: () => globalThis.__store }',
      '../i18n/ui-text': 'export const uiText = (key) => key',
      './slices/queue-recovery': 'export const MAX_ATTACHMENTS = 20, MAX_IMAGE_BYTES = 20 * 1024 * 1024'
    })] })
    const parsed = parseMessageClipboard(written[0]['text/html'])
    state.attachments = [{ kind: 'image', name: 'draft', data: 'AAAA' }]
    const missing = parseMessageClipboard(written[2]['text/html'] ?? '')
    ok(missing && attachMessageImages(missing, written[2]['text/plain']) === '看 @图?' && state.attachments.length === 1, '全部图片丢失时，不能引用目标草稿里已有的同序号图片')
    ok(parsed.length === 3 && parsed[0].data === png.toString('base64') && parsed[1] === null && parsed[2].data === other.data, '读回全部图片，缺的那张位置不变')
    ok(parseMessageClipboard('<img src="data:image/png;base64,AAAA">') === null, '别处复制的内容照旧处理')
    ok(parseMessageClipboard('<div data-inkstone-message="1"><img data-inkstone-image="1" src="https://example.com/a.png"></div>') === null, '不收网络图片')

    state.attachments = [{ kind: 'image', name: 'x', data: 'eHg=' }, { kind: 'file', name: 'f', data: '' }]
    ok(attachMessageImages(parsed, '@图1 @图2 @图3 @图9') === '@图2 @图? @图3 @图9', '输入框已有图片时编号顺延，缺图标成问号')
    ok(state.attachments.length === 4 && new Set(state.attachments.map((item) => item.name)).size === 4, '两张图都进附件且名字不同')
    ok(attachMessageImages(parsed, '@图3') === '@图3' && state.attachments.length === 4, '同一条再粘一次不重复加图')

    globalThis.window = { yan: { attachments: { read: async (value) => value === url ? { ok: true, data: 'QUJD', mimeType: 'image/png' } : { ok: false } } } }
    const loaded = await loadMessageImages([{ data: '', mimeType: 'image/png', url: 'file:///gone' }, { data: '', mimeType: 'image/png', url }])
    ok(loaded[0] === null && loaded[1].data === 'QUJD', '历史图片读回内容，读不到的留空位')

    const { useStore } = await loadRendererStore({ sources: { addImage: async () => ({ ok: true }) } })
    useStore.setState({ session: { sessionId: 'draft' } })
    globalThis.__store = { get attachments() { return useStore.getState().attachments }, addAttachments: useStore.getState().addAttachments }
    const image = (data) => ({ data, mimeType: 'image/png' })
    attachMessageImages([image('AAAA'), image('QUJD')], '')
    useStore.getState().removeAttachment(useStore.getState().attachments[0].id)
    ok(attachMessageImages([image('REVG')], '@图1') === '@图2' && useStore.getState().attachments[1]?.data === 'REVG', '删掉前图再粘贴同大小图片，不被剩余图片的旧序号去重')
    ok(attachMessageImages([image('A'.repeat(28 * 1024 * 1024))], '@img1') === '@img?' && useStore.getState().attachments.length === 2, '超过草稿容量的图片不加入，也不指向已有附件')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

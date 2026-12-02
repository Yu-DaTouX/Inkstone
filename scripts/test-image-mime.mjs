import './lib/test-isolate.mjs'
import { join } from 'node:path'
import { build } from 'esbuild'
import { runSuite } from './lib/test-suite.mjs'
import imageLabelsExtension from '../resources/pi-extensions/image-labels.js'

const PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const JPEG_BYTES = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
const GIF87_BYTES = Buffer.from('GIF87a\x01\x00\x01\x00', 'latin1')
const GIF89_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')
const WEBP_BYTES = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from([0x24, 0x00, 0x00, 0x00]), Buffer.from('WEBP', 'ascii'), Buffer.from('VP8 ', 'ascii')])
const BMP_BYTES = Uint8Array.from([0x42, 0x4d, 0x36, 0x00, 0x00, 0x00])
const AVIF_BYTES = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x1c]), Buffer.from('ftypavif', 'ascii'), Buffer.from([0, 0, 0, 0]), Buffer.from('mif1avif', 'ascii')])
const AVIF_COMPAT_BYTES = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x1c]), Buffer.from('ftypmif1', 'ascii'), Buffer.from([0, 0, 0, 0]), Buffer.from('miafavis', 'ascii')])

await runSuite(import.meta.url, async (ok) => {
  const out = join('out', 'test', 'image-mime.mjs')
  await build({
    entryPoints: ['src/shared/image-mime.ts'],
    outfile: out,
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent'
  })
  const { detectImageMimeFromBytes, detectImageMimeFromBase64, normalizeImageMime, resolveImageMime } = await import('../out/test/image-mime.mjs')

  console.log('\n--- Magic Bytes 识别 ---')
  ok(detectImageMimeFromBytes(PNG_BYTES) === 'image/png', '识别 PNG 魔数')
  ok(detectImageMimeFromBytes(JPEG_BYTES) === 'image/jpeg', '识别 JPEG 魔数')
  ok(detectImageMimeFromBytes(GIF87_BYTES) === 'image/gif', '识别 GIF87a 魔数')
  ok(detectImageMimeFromBytes(GIF89_BYTES) === 'image/gif', '识别 GIF89a 魔数')
  ok(detectImageMimeFromBytes(WEBP_BYTES) === 'image/webp', '识别 WebP 魔数')
  ok(detectImageMimeFromBytes(BMP_BYTES) === 'image/bmp', '识别 BMP 魔数')
  ok(detectImageMimeFromBytes(AVIF_BYTES) === 'image/avif', '识别 AVIF major brand')
  ok(detectImageMimeFromBytes(AVIF_COMPAT_BYTES) === 'image/avif', '识别 AVIF compatible brand')
  ok(detectImageMimeFromBytes(Buffer.from('not-an-image')) === null, '未知内容返回 null')
  ok(detectImageMimeFromBytes(new Uint8Array(0)) === null, '空字节返回 null')

  const webpB64 = WEBP_BYTES.toString('base64')
  const pngB64 = Buffer.from(PNG_BYTES).toString('base64')
  const jpegB64 = Buffer.from(JPEG_BYTES).toString('base64')

  ok(detectImageMimeFromBase64(webpB64) === 'image/webp', '从 Base64 识别 WebP')
  ok(detectImageMimeFromBase64(`data:image/jpeg;base64,${webpB64}`) === 'image/webp', '从错标 MIME 的 data URL 识别真实 WebP')
  ok(detectImageMimeFromBase64(`  ${pngB64.slice(0, 8)}\n${pngB64.slice(8)}`) === 'image/png', '忽略 Base64 空白与换行')
  ok(detectImageMimeFromBase64('***invalid***') === null, '非法 Base64 返回 null')

  ok(normalizeImageMime('IMAGE/JPG; charset=binary') === 'image/jpeg', '规范化 image/jpg')
  ok(normalizeImageMime('image/pjpeg') === 'image/jpeg', '规范化 image/pjpeg')
  ok(normalizeImageMime('image/x-png') === 'image/png', '规范化 image/x-png')

  ok(resolveImageMime('image/jpeg', webpB64) === 'image/webp', '声明 image/jpeg 但实为 WebP 时纠正为 image/webp')
  ok(resolveImageMime('image/png', JPEG_BYTES) === 'image/jpeg', '声明 image/png 但实为 JPEG 时纠正为 image/jpeg')
  ok(resolveImageMime('image/jpg', Buffer.from('plain-bytes')) === 'image/jpeg', '无法识别魔数时回退规范化声明类型')
  ok(resolveImageMime('', Buffer.from('plain-bytes')) === 'image/png', '声明为空且无法识别时回退默认 image/png')

  console.log('\n--- pi 扩展 context 图片 MIME 兜底 ---')
  let onContext
  imageLabelsExtension({ on: (name, fn) => { if (name === 'context') onContext = fn } })
  ok(typeof onContext === 'function', 'image-labels 扩展注册了 context 监听')

  const singleRes = onContext({
    messages: [
      { role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image', data: webpB64, mimeType: 'image/jpeg' }] }
    ]
  })
  ok(singleRes?.messages?.[0]?.content?.length === 2, '单图不增加编号文本')
  ok(singleRes?.messages?.[0]?.content?.[1]?.mimeType === 'image/webp', '单图 user 消息中的错标 WebP 被修正')

  const multiRes = onContext({
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: '对比这两张' },
          { type: 'image', data: webpB64, mimeType: 'image/jpeg' },
          { type: 'image', data: pngB64, mimeType: 'image/jpeg' }
        ]
      }
    ]
  })
  const multiParts = multiRes?.messages?.[0]?.content ?? []
  ok(multiParts.filter((p) => p.type === 'text').some((p) => p.text === '图1：'), '多图保留图1编号')
  ok(multiParts.filter((p) => p.type === 'image')[0]?.mimeType === 'image/webp', '多图第 1 张修正为 image/webp')
  ok(multiParts.filter((p) => p.type === 'image')[1]?.mimeType === 'image/png', '多图第 2 张修正为 image/png')

  const toolRes = onContext({
    messages: [
      { role: 'toolResult', content: [{ type: 'image', data: jpegB64, mimeType: 'image/png' }] }
    ]
  })
  ok(toolRes?.messages?.[0]?.content?.[0]?.mimeType === 'image/jpeg', 'toolResult 中的错标图片也被修正')

  const unchanged = onContext({
    messages: [
      { role: 'user', content: [{ type: 'text', text: '正常' }, { type: 'image', data: pngB64, mimeType: 'image/png' }] }
    ]
  })
  ok(unchanged === undefined, 'MIME 已正确的单图消息不产生多余改写')
})

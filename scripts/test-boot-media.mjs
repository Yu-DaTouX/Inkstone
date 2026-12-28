import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const { bootOptions, readBootOptions, saveBootOptions, bootFileError, mountBootMedia } = await compile('src/renderer/src/lib/boot-media.ts')
  const original = { enabled: false, effect: 'fade', fit: 'cover', size: 100 }
  assert.deepEqual(bootOptions({ enabled: 1, effect: 'other', fit: 'bad', size: NaN }), original)
  ok(bootOptions({ size: 10 }).size === 65 && bootOptions({ size: 200 }).size === 145, '尺寸限制在预览支持的区间')
  const mb = 1024 ** 2
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/webm', 'video/mp4']) {
    const max = (type.startsWith('video/') ? 20 : 5) * mb
    assert.equal(bootFileError({ type, size: max }), null)
    assert.equal(bootFileError({ type, size: max + 1 }), 'size')
    assert.equal(bootFileError({ type, size: 0 }), 'format')
  }
  ok(bootFileError({ type: 'image/svg+xml', size: 256 }) === 'format', '不接受可执行文档或未支持的类型')
  let saved = '{'
  const opts = { enabled: true, effect: 'zoom', fit: 'contain', size: 125 }
  class Element {
    style = { setProperty: (name, value) => { this.style[name] = value } }
    dataset = {}
    removeAttribute(name) { delete this[name] }
    remove() { this.removed = true }
  }
  class Video extends Element {
    play() { this.playing = true; return Promise.resolve() }
    pause() { this.playing = false }
    load() {}
  }
  let node
  const host = { append: (element) => { node = element } }
  const env = {
    localStorage: { getItem: () => saved, setItem: (_, value) => { saved = value } },
    Image: Element, HTMLVideoElement: Video, document: { createElement: () => new Video() }
  }
  const previous = new Map(Object.keys(env).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  try {
    for (const [key, value] of Object.entries(env)) Object.defineProperty(globalThis, key, { value, configurable: true })
    assert.deepEqual(readBootOptions(), original)
    saveBootOptions(opts)
    assert.deepEqual(readBootOptions(), opts)
    const media = { file: new Blob(['video'], { type: 'video/mp4' }), poster: new Blob(['frame'], { type: 'image/png' }) }
    let ready = 0
    const release = mountBootMedia(host, media, opts, false, () => ready++, assert.fail)
    ok(node.hidden && node.playing && node.muted && node.loop && node.style.objectFit === 'contain', '视频静音循环，第一帧之前不展示')
    node.onloadeddata()
    assert.equal(node.dataset.effect, 'zoom')
    release()
    node.onloadeddata()
    node.onerror()
    ok(ready === 1 && !node.playing && node.removed && !node.src, '退出时停止解码并忽略迟到的播放事件')
    const still = mountBootMedia(host, media, opts, true, () => ready++, assert.fail)
    node.onload()
    ok(!(node instanceof Video) && node.dataset.effect === 'none' && node.style.objectFit === 'contain', '减少动效时仅挂载静态首帧并保留视频适配')
    still()
    const image = mountBootMedia(host, { ...media, file: media.poster }, opts, false, () => {}, assert.fail)
    ok(node.style['--boot-scale'] === '1.25', '图像使用自定义比例')
    image()
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})

import './lib/test-isolate.mjs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { crc32, deflateSync } from 'node:zlib'
import { hasTransparentArea } from '../resources/pi-extensions/image-alpha.js'
import { IMAGE_MAX_BYTES } from '../resources/pi-extensions/image-limit.js'
import { imageSize, isTall } from '../resources/pi-extensions/image-split.js'
import { selectedPiRuntime } from './lib/pi-runtime-location.mjs'
import { runSuite } from './lib/test-suite.mjs'

const MIB = 1024 * 1024
const WIDTH = 1920
const HEIGHT = 1080

/** 每个字节只有低几位是噪声，体积随 bits 变大，尺寸不变；alpha(x, y) 给出时生成 RGBA */
function png(width, height, bits, alpha) {
  const channels = alpha ? 4 : 3
  const row = width * channels + 1
  const raw = Buffer.alloc(row * height)
  let seed = 7
  for (let i = 0; i < raw.length; i++) {
    if (i % row === 0) continue
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    const x = Math.floor((i % row - 1) / channels)
    raw[i] = alpha && (i % row - 1) % 4 === 3 ? alpha(x, Math.floor(i / row)) : 96 + ((seed >>> 16) & ((1 << bits) - 1))
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, alpha ? 6 : 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

function size(base64) {
  const b = Buffer.from(base64, 'base64')
  if (b[0] === 0x89) return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`
  for (let i = 2; i < b.length;) {
    const marker = b[i + 1]
    if (marker >= 0xc0 && marker <= 0xc2) return `${b.readUInt16BE(i + 7)}x${b.readUInt16BE(i + 5)}`
    i += 2 + b.readUInt16BE(i + 2)
  }
  return '?'
}

const imagesIn = (body) => body.messages.flatMap((message) => Array.isArray(message.content) ? message.content : [])
  .filter((part) => part.type === 'image_url').map((part) => part.image_url.url.split(',')[1])

const textsIn = (body) => body.messages.flatMap((message) => Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }])
  .filter((part) => part.type === 'text').flatMap((part) => (part.text ?? '').split('\n'))

await runSuite(import.meta.url, async (ok, compile) => {
  const { imagesOf } = await compile('src/main/normalize.ts')
  const clear = png(WIDTH, HEIGHT, 3, (x) => x < WIDTH / 2 ? 0 : 255)
  const glass = png(WIDTH, HEIGHT, 3, (x, y) => x + y < 20 ? 0 : x < WIDTH / 3 ? 115 : 255)
  ok(hasTransparentArea(clear), '半边全透明的图算透明')
  ok(!hasTransparentArea(glass), '圆角加半透明窗口材质不算透明')
  ok(!hasTransparentArea(png(64, 64, 3)) && !hasTransparentArea(Buffer.from('nope')), '没有 alpha 通道或不是图片时不算透明')

  ok(isTall({ width: 564, height: 4357 }) && !isTall({ width: 1440, height: 3200 }) && !isTall({ width: 3024, height: 4032 }) && !isTall({ width: 9000, height: 900 }),
    '只切缩到一半以下的长图，手机截图、竖拍照片、横图都不切')

  const dir = await mkdtemp(join(tmpdir(), 'inkstone-test-image-limit-'))
  const big = png(WIDTH, HEIGHT, 3)
  const small = png(320, 200, 3)
  const noisy = png(1200, 1000, 8)
  ok(big.length * 4 / 3 > IMAGE_MAX_BYTES && big.length * 4 / 3 < 4.5 * MIB, `夹具截图落在新旧上限之间（${(big.length / MIB).toFixed(1)} MB）`)
  const file = join(dir, 'shot.png')
  await writeFile(file, big)
  const tall = png(600, 4400, 2)
  const tallFile = join(dir, 'tall.png')
  await writeFile(tallFile, tall)
  const shotTool = join(dir, 'shot-tool.mjs')
  const smallFile = join(dir, 'small.png')
  await writeFile(smallFile, small)
  await writeFile(shotTool, `import { readFileSync } from 'node:fs'
const image = (file) => ({ type: 'image', data: readFileSync(file).toString('base64'), mimeType: 'image/png' })
const tool = (name, files) => ({ name, label: name, description: 'fixture', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: files.map(image) }) })
export default (pi) => {
  pi.registerTool(tool('shot', ${JSON.stringify([file])}))
  pi.registerTool(tool('album', ${JSON.stringify([smallFile, tallFile, smallFile])}))
}\n`)

  const requests = []
  let call
  let blind = false
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const part of req) chunks.push(part)
    const raw = Buffer.concat(chunks)
    requests.push({ bytes: raw.length, body: JSON.parse(raw.toString()) })
    if (blind && imagesIn(requests.at(-1).body).length) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'this model does not support image input' } }))
      return
    }
    const now = call
    call = undefined
    const delta = now ? { tool_calls: [{ index: 0, id: `c${requests.length}`, type: 'function', function: { name: now.name, arguments: JSON.stringify(now.args) } }] } : { content: 'ok' }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const choice of [{ delta: { role: 'assistant', ...delta }, finish_reason: null }, { delta: {}, finish_reason: now ? 'tool_calls' : 'stop' }]) {
      res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'one', choices: [{ index: 0, ...choice }] })}\n\n`)
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const cli = join(selectedPiRuntime(resolve('resources/pi-runtime')), 'dist/bundle/cli.js')
  let runs = 0

  async function withPi({ extension, settings = {}, limits }, run) {
    const home = join(dir, `run-${++runs}`)
    const agentDir = join(home, 'agent')
    await mkdir(agentDir, { recursive: true })
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ packages: [], defaultProvider: 'fixture', defaultModel: 'one', compaction: { enabled: false }, ...settings }))
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'test-only',
      models: [{ id: 'one', name: 'one', reasoning: false, input: ['text', 'image'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 2048, ...(limits ? { inputLimits: limits } : {}) }] } } }))
    const extensions = [shotTool, ...(extension ? [resolve('resources/pi-extensions', extension)] : [])]
    const child = spawn(process.execPath, [cli, '--mode', 'rpc', '--no-session', '--no-extensions', '--no-skills', '--no-context-files', ...extensions.flatMap((path) => ['--extension', path])], {
      cwd: dir,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, YAN_DATA_DIR: join(home, 'data'), HOME: home, USERPROFILE: home, PI_OFFLINE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    let stderr = ''
    let settled
    const problems = []
    child.stderr.on('data', (data) => { stderr += data })
    createInterface({ input: child.stdout }).on('line', (line) => {
      let event
      try { event = JSON.parse(line) } catch { return }
      if (event.type === 'extension_error' || event.success === false) problems.push(line.slice(0, 400))
      if (event.type === 'agent_settled') settled?.()
    })
    const turn = async (images, tool, message = 'look') => {
      call = tool
      let timer
      const done = new Promise((resolveTurn, reject) => {
        settled = resolveTurn
        timer = setTimeout(() => reject(new Error(`等待超时 ${problems.join('\n')} ${stderr.slice(-600)}`)), 40000)
      })
      child.stdin.write(`${JSON.stringify({ type: 'prompt', message, ...(images ? { images: images.map((data) => ({ type: 'image', data: data.toString('base64'), mimeType: data[0] === 0xff ? 'image/jpeg' : 'image/png' })) } : {}) })}\n`)
      try { await done } finally { clearTimeout(timer) }
      if (problems.length) throw new Error(problems.join('\n'))
      return requests.at(-1)
    }
    try { return await run(turn) } finally {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
  }

  const original = big.toString('base64')
  const fits = (data) => data.length < IMAGE_MAX_BYTES && size(data) === `${WIDTH}x${HEIGHT}`
  const describe = (list) => list.map((data) => `${data.length} ${size(data)}`).join(', ')
  try {
    let before = 0
    await withPi({}, async (turn) => {
      const first = imagesIn((await turn([big])).body)
      ok(first.length === 1 && first[0] === original, '对照：不加载扩展时 pi 原样发送')
      for (let i = 0; i < 4; i++) before = (await turn([big])).bytes
    })
    for (const extension of ['image-labels.js', 'subagent-guide.js']) {
      await withPi({ extension }, async (turn) => {
        const pasted = imagesIn((await turn([big, small])).body)
        ok(pasted.length === 2 && fits(pasted[0]), `${extension}：粘贴的大图降到 1 MiB 以内，尺寸不变`, describe(pasted))
        ok(pasted[1] === small.toString('base64'), `${extension}：小图一个字节都不改`)
        const read = imagesIn((await turn(undefined, { name: 'read', args: { path: file } })).body)
        ok(read.length === 3 && fits(read[2]), `${extension}：read 读到的图同样受限`, describe(read))
        const shot = imagesIn((await turn(undefined, { name: 'shot', args: {} })).body)
        ok(shot.length === 4 && fits(shot[3]), `${extension}：工具返回的截图同样受限`, describe(shot))
        ok(shot.slice(0, 3).every((data, i) => data === read[i]), `${extension}：历史图片逐字节不变，不破坏缓存前缀`)
      })
    }
    await withPi({ extension: 'image-labels.js' }, async (turn) => {
      let after = 0
      for (let i = 0; i < 5; i++) after = (await turn([big])).bytes
      ok(after < before / 2, `连发 5 张后的请求体积 ${(before / MIB).toFixed(1)} MB → ${(after / MIB).toFixed(1)} MB`)
    })
    await withPi({ extension: 'image-labels.js' }, async (turn) => {
      blind = true
      try {
        ok(imagesIn((await turn([small])).body).length === 1, '端点拒收图片的那一次确实带了图')
        const { body } = await turn(undefined, undefined, '只发文字')
        ok(imagesIn(body).length === 0 && textsIn(body).includes('只发文字'), '拒收之后只发文字，历史里的图不再重发，不会一直失败')
      } finally {
        blind = false
      }
      ok(imagesIn((await turn([small])).body).length === 1, '端点修好后，新发的图照常带上')
    })
    await withPi({ extension: 'image-labels.js' }, async (turn) => {
      const sent = imagesIn((await turn([clear, glass])).body)
      ok(sent[0] === clear.toString('base64'), '大片透明的图保持 PNG 原样，不会变成黑底')
      ok(fits(sent[1]), '半透明窗口截图照常压缩', describe(sent))
      const shrunk = imagesIn((await turn([noisy])).body).at(-1)
      ok(size(shrunk) === '1200x1000', '压不进 1 MiB 也不缩尺寸', describe([shrunk]))
    })
    for (const extension of ['image-labels.js', 'subagent-guide.js']) {
      await withPi({ extension }, async (turn) => {
        const { body } = await turn([tall, small])
        const sent = imagesIn(body)
        ok(sent.map(size).join(' ') === '273x2000 600x1500 600x1500 600x1600 320x200', `${extension}：长图发缩略图加原宽切段，后面的图照旧`, describe(sent))
        const labels = textsIn(body).filter((text) => text.startsWith('[Part '))
        ok(labels.length === 3 && labels[1] === '[Part 2/3 of the tall image above: rows 1400-2900 of 4400. The top 100 rows repeat the end of part 1; count anything there once.]' && !labels[0].includes('repeat'), `${extension}：每段注明行范围，相邻两段有重叠`, labels.join('\n'))
        const shown = imagesOf(sent.map((data) => ({ type: 'image', data, mimeType: 'image/jpeg' })))
        ok(shown.length === 2 && shown[0].data === sent[0] && shown[1].data === sent[4], `${extension}：界面仍只显示两张图`)
        const readBody = (await turn(undefined, { name: 'read', args: { path: 'tall.png' } })).body
        const read = imagesIn(readBody)
        ok(read.slice(5).map(size).join(' ') === '600x1500 600x1500 600x1600', `${extension}：read 读长图会回到原文件切，切段盖满整图时不再发缩略图`, describe(read.slice(5)))
        ok(read.slice(0, 5).every((data, i) => data === sent[i]), `${extension}：切段进历史后逐字节不变`)
        const readTexts = textsIn({ messages: readBody.messages.filter((message) => message.role === 'tool') })
        ok(readTexts.includes('[Image: original 600x4400, shown below in 3 parts.]') && !readTexts.some((text) => text.includes('displayed at')) &&
          readTexts.filter((text) => /^\[Part \d\/3 of a tall image: /.test(text)).length === 3, `${extension}：不发缩略图时，说明文字也不再指向它`, readTexts.join('\n'))
        const album = imagesIn((await turn(undefined, { name: 'album', args: {} })).body)
        ok(album.slice(8).map(size).join(' ') === '320x200 600x1500 600x1500 600x1600 320x200', `${extension}：同一结果里的其他图片照常发送`, describe(album.slice(8)))
        ok(album.slice(0, 8).every((data, i) => data === read[i]), `${extension}：省掉缩略图后历史仍逐字节不变`)
      })
    }
    await withPi({ extension: 'image-labels.js' }, async (turn) => {
      const { body } = await turn([tall, small], undefined, '看 @图2\n\n（附图按添加顺序编号：图1、图2）')
      const parts = body.messages.at(-1).content.map((part) => part.type === 'text' ? part.text : 'image')
      ok(parts.filter((text) => /^图\d：$/.test(text)).join() === '图1：,图2：' && parts.indexOf('图2：') === parts.length - 2, '切段不占图片编号', parts.join('|'))
      const long = png(1600, 14000, 1)
      const sent = await turn([long])
      const segments = imagesIn(sent.body).slice(-5)
      const labels = textsIn(sent.body).filter((text) => text.startsWith('[Part ')).slice(-4)
      const path = JSON.parse(/path ("(?:[^"\\\\]|\\\\.)*")/.exec(labels[2])?.[1] ?? '""')
      ok(segments.map(size).join(' ') === '229x2000 1500x1500 1500x1500 1500x1500 1500x1500' &&
        ['rows 0-1600 of', 'rows 1493-3093 of', 'rows 10907-12507 of', 'rows 12400-14000 of'].every((rows, i) => labels[i].includes(rows)), '超过 6 段时给前 2 段和后 2 段', labels.join('\n'))
      ok(labels[2].includes('Rows 3093-10907 are missing') && labels[2].includes('offset 2986') && !labels[2].includes('repeat') && !labels[3].includes('follow'), '写明缺哪些行和怎么取', labels[2])
      ok((await readFile(path)).equals(long), '原图按路径能读到，内容一致', path)
      const more = await turn(undefined, { name: 'read', args: { path, offset: 2986 } })
      const fetched = textsIn(more.body).filter((text) => text.startsWith('[Part ')).slice(-4)
      ok(['rows 2986-4586 of', 'rows 4479-6079 of', 'rows 5972-7572 of', 'rows 7465-9065 of'].every((rows, i) => fetched[i].includes(rows)) && fetched[3].includes('Rows 9065-14000 follow') && fetched[3].includes('offset 8958'),
        'read 带 offset 从指定行接着给，并提示下一次从哪开始', fetched.join('\n'))
      const partial = imagesIn(more.body).slice(-5)
      ok(size(partial[0]) === '229x2000' && fetched.every((text) => text.includes('of the tall image above')) && textsIn(more.body).some((text) => text.includes('displayed at 229x2000')),
        '切段没盖满整图时保留缩略图和它的说明', describe(partial))
      const tail = textsIn((await turn(undefined, { name: 'read', args: { path, offset: 99999 } })).body).filter((text) => text.startsWith('[Part ')).at(-1)
      ok(tail.includes('Part 1/1') && tail.includes('rows 12400-14000 of'), 'offset 超出图高时给最后一段', tail)
    })
    await withPi({ extension: 'image-labels.js', settings: { images: { autoResize: false } } }, async (turn) => {
      ok(imagesIn((await turn([big])).body)[0] === original, '关掉「自动缩小大图」后原样发送')
      ok(imagesIn((await turn([tall])).body).length === 2, '关掉「自动缩小大图」后长图也不切')
    })
    await withPi({ extension: 'image-labels.js', limits: { images: { resize: { maxBytes: 4 * MIB } } } }, async (turn) => {
      ok(imagesIn((await turn([big])).body)[0] === original, 'models.json 里放宽的上限照样生效')
    })
  } finally {
    server.closeAllConnections()
    server.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

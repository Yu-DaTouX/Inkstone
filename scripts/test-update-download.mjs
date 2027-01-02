import './lib/test-isolate.mjs'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { runSuite } from './lib/test-suite.mjs'

const BLOCK = 16_384
const MB = 1024 * 1024
const sha512 = (data) => createHash('sha512').update(data).digest('base64')
const blockMap = (data) => {
  const sizes = []
  const checksums = []
  for (let at = 0; at < data.length; at += BLOCK) {
    const block = data.subarray(at, at + BLOCK)
    sizes.push(block.length)
    checksums.push(createHash('sha256').update(block).digest('base64').slice(0, 24))
  }
  return { version: '2', files: [{ name: 'file', offset: 0, sizes, checksums }] }
}

await runSuite(import.meta.url, async (ok, compile, { tempDir }) => {
  const mod = await compile('src/main/update-download.ts')
  const before = randomBytes(18 * MB)
  const after = Buffer.concat([before.subarray(0, 5 * MB), randomBytes(6 * MB), before.subarray(5 * MB, 17 * MB), randomBytes(1234)])
  // 隔几块改一点，模拟零碎的小改动
  for (const at of [100, 104, 108, 300]) randomBytes(50).copy(after, at * BLOCK)
  const oldMap = blockMap(before)
  const newMap = blockMap(after)

  {
    const plan = mod.differentialPlan(oldMap, newMap, after.length)
    const pieces = [...plan.copy.map((r) => ({ ...r, copy: true })), ...plan.download].sort((a, b) => a.start - b.start)
    let at = 0
    const built = Buffer.alloc(after.length)
    for (const piece of pieces) {
      if (piece.start !== at) break
      ;(piece.copy ? before.subarray(piece.from, piece.from + piece.end - piece.start) : after.subarray(piece.start, piece.end)).copy(built, piece.start)
      at = piece.end
    }
    ok(at === after.length && built.equals(after), '复制段和下载段首尾相接、不重叠，拼出来就是新安装包')
    const small = plan.download.filter((r) => r.end <= 110 * BLOCK)
    ok(small.length === 1, '挨得近的小改动并成一段下载', JSON.stringify(small))
    ok(plan.download.every((r) => r.end - r.start <= 4 * MB), '大段切开，方便多条连接分担和断点续传')
    ok(mod.differentialPlan({ ...oldMap, version: '1' }, newMap, after.length) === null && mod.differentialPlan(oldMap, newMap, after.length + 1) === null && mod.differentialPlan({ version: '2', files: [{ name: 'file' }] }, newMap, after.length) === null, 'blockmap 版本、长度或结构不对时不做分段更新')
  }

  const state = {}
  const reset = () => Object.assign(state, { requests: 0, hops: 0, bytes: 0, direct: 0, denySigned: 0, breakAfter: Infinity, ranges: true, body: after, newMap: gzipSync(JSON.stringify(newMap)), oldMap: gzipSync(JSON.stringify(oldMap)), refuse: null })
  reset()
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname.endsWith('/new.exe.blockmap')) return state.newMap ? response.end(state.newMap) : response.writeHead(404).end()
    if (url.pathname.endsWith('/old.exe.blockmap')) return state.oldMap ? response.end(state.oldMap) : response.writeHead(404).end()
    if (request.headers['x-connection'] === state.refuse) return request.socket.destroy()
    if (url.pathname === '/release/new.exe') state.hops++
    if (url.pathname === '/release/new.exe') return response.writeHead(302, { location: '/signed/new.exe' }).end()
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '')
    state.requests++
    if (state.denySigned > 0 && state.requests > 1) { state.denySigned--; return response.writeHead(403).end() }
    if (state.requests > state.breakAfter) return request.socket.destroy()
    if (!state.ranges || !range) return response.writeHead(200).end(state.body)
    const part = state.body.subarray(Number(range[1]), Number(range[2]) + 1)
    state.bytes += part.length
    response.writeHead(206, { 'content-range': `bytes ${range[1]}-${range[2]}/${state.body.length}` }).end(part)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const fetchers = ['a', 'b', 'c'].map((id) => (url, init) => fetch(url, { ...init, headers: { ...init.headers, 'x-connection': id } }))
  const seed = async ({ installer = before, map } = {}) => {
    const cacheDir = await tempDir('inkstone-update-download-')
    if (installer) await writeFile(join(cacheDir, 'installer.exe'), installer)
    if (map) await writeFile(join(cacheDir, 'current.blockmap'), gzipSync(JSON.stringify(map)))
    return cacheDir
  }
  const run = (cacheDir, extra = {}) => mod.downloadUpdateFile({
    url: `${origin}/release/new.exe`, oldBlockMapUrl: `${origin}/release/old.exe.blockmap`, version: '2.0.0', name: 'new.exe',
    size: after.length, sha512: sha512(after), cacheDir, fetchers, retryDelayMs: 1, ...extra
  })
  const pendingFile = (cacheDir) => readFile(join(cacheDir, 'pending', 'new.exe'))
  const empty = async (cacheDir) => (await readdir(join(cacheDir, 'pending')).catch(() => [])).length === 0

  try {
    {
      const cacheDir = await seed()
      await mkdir(join(cacheDir, 'pending'))
      await writeFile(join(cacheDir, 'pending', 'older.exe'), 'older')
      const percents = []
      const result = await run(cacheDir, { onProgress: (percent) => percents.push(percent), admin: true })
      const info = JSON.parse(await readFile(join(cacheDir, 'pending', 'update-info.json'), 'utf8'))
      ok(result.ready && (await pendingFile(cacheDir)).equals(after) && state.bytes < 7 * MB, '只下载改动部分，拼好的安装包逐字节一致', String(state.bytes))
      ok(info.fileName === 'new.exe' && info.sha512 === sha512(after) && info.isAdminRightsRequired === true, '缓存说明与 electron-updater 的格式一致')
      ok(JSON.stringify(JSON.parse(gunzipSync(await readFile(join(cacheDir, 'pending', 'current.blockmap'))))) === JSON.stringify(newMap), '新版 blockmap 一并留下，下次更新接着用')
      ok(!existsSync(join(cacheDir, 'pending', 'older.exe')) && !existsSync(join(cacheDir, 'download.part')) && !existsSync(join(cacheDir, 'download.part.json')), '上一个待装版本和临时文件都清掉')
      ok((await readFile(join(cacheDir, 'installer.exe'))).equals(before), '不动当前版本的安装包缓存')
      ok(percents[0] === 0 && percents.at(-1) === 100 && percents.every((value, index) => !index || value >= percents[index - 1]), '进度从 0 走到 100，不倒退')
      const requests = state.requests
      ok((await run(cacheDir)).ready && state.requests === requests, '已经下好的安装包不再下载')
    }
    {
      reset()
      const cacheDir = await seed({ map: newMap })
      await run(cacheDir)
      ok(state.bytes < 7 * MB && (await pendingFile(cacheDir)).equals(after), '缓存的 blockmap 说的是另一版时改用当前版本自己的')
    }
    {
      reset()
      const cacheDir = await seed({ installer: null })
      const result = await run(cacheDir)
      ok(result.ready && result.downloaded === after.length && (await pendingFile(cacheDir)).equals(after), '本机没有旧安装包时整包下载')
    }
    {
      // Electron 的 net.fetch 不给跳转后的地址（response.url 是空的），要靠 resolveUrl 查
      reset()
      const cacheDir = await seed({ installer: null })
      const blind = fetchers.map((fetcher) => async (url, init) => {
        const { body, status, headers } = await fetcher(url, init)
        return new Response(body, { status, headers })
      })
      const lookups = []
      const resolveUrl = async (url) => { lookups.push(url); return `${origin}/signed/new.exe` }
      const result = await run(cacheDir, { fetchers: blind, resolveUrl })
      ok(result.ready && state.requests > 3 && state.hops === 0 && lookups.length === 1, '跳转后的地址只查一次，每一段都直接去下载源', JSON.stringify({ hops: state.hops, requests: state.requests, lookups }))
      reset()
      state.denySigned = 1
      lookups.length = 0
      const again = await run(await seed({ installer: null }), { fetchers: blind, resolveUrl })
      ok(again.ready && state.hops === 0 && lookups.length === 2, '地址过期被拒后重新查一次再接着下', JSON.stringify({ hops: state.hops, lookups }))
    }
    {
      reset()
      const damaged = Buffer.from(before)
      randomBytes(100).copy(damaged, 9 * MB)
      const cacheDir = await seed({ installer: damaged })
      const result = await run(cacheDir)
      ok(result.ready && (await pendingFile(cacheDir)).equals(after), '旧安装包坏了、拼出来校验不过时改为整包下载')
    }
    {
      reset()
      state.body = Buffer.from(after)
      randomBytes(100).copy(state.body, 7 * MB)
      const cacheDir = await seed()
      const result = await run(cacheDir)
      ok(!result.ready && await empty(cacheDir) && !existsSync(join(cacheDir, 'download.part')), '下载源给的内容与 SHA-512 不符时什么也不留给安装')
    }
    {
      reset()
      const cacheDir = await seed({ installer: null })
      state.breakAfter = 3
      const failed = await run(cacheDir).then(() => false, () => true)
      ok(failed && await empty(cacheDir) && existsSync(join(cacheDir, 'download.part.json')), '断网时报失败，只留下续传用的半成品')
      reset()
      const result = await run(cacheDir)
      ok(result.ready && result.resumed > 0 && result.downloaded === after.length - result.resumed && (await pendingFile(cacheDir)).equals(after), '下次接着下，不从头来', JSON.stringify(result))
    }
    {
      reset()
      const cacheDir = await seed({ installer: null })
      state.breakAfter = 3
      await run(cacheDir).catch(() => undefined)
      reset()
      const journal = join(cacheDir, 'download.part.json')
      await writeFile(journal, JSON.stringify({ ...JSON.parse(await readFile(journal, 'utf8')), sha512: 'other' }))
      const result = await run(cacheDir)
      ok(result.ready && result.resumed === 0, '半成品属于另一个安装包时不续传')
      await writeFile(journal, JSON.stringify({ version: '2.0.0', sha512: 'x', size: 10, done: [] }))
      await writeFile(join(cacheDir, 'download.part'), 'half')
      await mod.dropStalePartialDownload(cacheDir, () => true)
      const kept = existsSync(join(cacheDir, 'download.part'))
      await mod.dropStalePartialDownload(cacheDir, (version) => version !== '2.0.0')
      ok(kept && !existsSync(join(cacheDir, 'download.part')) && !existsSync(journal), '还要装的半成品留着，已经用不上的清掉')
    }
    {
      reset()
      state.refuse = 'b'
      const cacheDir = await seed()
      ok((await run(cacheDir)).ready && (await pendingFile(cacheDir)).equals(after), '有一条连接一直连不上时由其余连接下完')
    }
    {
      reset()
      state.denySigned = 2
      const cacheDir = await seed()
      ok((await run(cacheDir)).ready && (await pendingFile(cacheDir)).equals(after), '跳转后的临时地址过期时重新从发布页取地址')
    }
    {
      reset()
      state.ranges = false
      const cacheDir = await seed()
      const reason = await run(cacheDir).then(() => '', (error) => error.message)
      ok(/requested range/.test(reason) && await empty(cacheDir) && state.requests === 1, '下载源不支持分段时马上交回原来的下载方式', reason)
    }
    {
      reset()
      const cacheDir = await seed()
      const reason = await run(cacheDir, { stallMs: 50, fetchers: [(url, init) => url.endsWith('.blockmap') ? fetch(url, init) : new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))] }).then(() => '', (error) => error.message)
      ok(/stalled/.test(reason) && await empty(cacheDir), '一直没有数据的连接会超时，不会卡住更新', reason)
    }
    ok(await run(await seed(), { name: '../new.exe' }).then(() => false, () => true), '安装包名字带路径时拒绝')
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }

  // 接进更新流程：先试多连接下载，失败照旧走 electron-updater
  const directory = await tempDir('inkstone-update-flow-')
  const cacheDir = join(directory, 'cache')
  const model = { directory, cacheDir, downloads: 0, fetched: [], serve: false, release: { tag_name: 'v2.0.0', assets: [{ name: 'latest.yml' }], html_url: '' } }
  globalThis.__updateDownloadFlow = model
  model.file = { url: 'App-2.0.0.exe', sha512: sha512(after), size: after.length }
  model.respond = (url, init) => {
    model.fetched.push(url)
    if (!model.serve) return new Response(null, { status: 404 })
    const source = url.endsWith('.blockmap') ? null : after
    if (!source) return new Response(url.includes('2.0.0') ? gzipSync(JSON.stringify(newMap)) : gzipSync(JSON.stringify(oldMap)))
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.range)
    return new Response(source.subarray(+start, +end + 1), { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${source.length}` } })
  }
  const host = { name: 'update-download-host', setup(b) {
    b.onResolve({ filter: /^(electron|electron-updater)$/ }, ({ path }) => ({ path, namespace: 'flow-host' }))
    b.onLoad({ filter: /.*/, namespace: 'flow-host' }, ({ path }) => ({ loader: 'js', contents: path === 'electron'
      ? `const m=globalThis.__updateDownloadFlow;export const app={getVersion:()=>'1.0.0',getPath:()=>m.directory,isPackaged:true};export const net={fetch:async()=>({ok:true,json:async()=>m.release}),request:({url})=>{const on={};m.lookups.push(url);return {on:(name,run)=>{on[name]=run},abort(){},end(){setTimeout(()=>m.serve?on.redirect(302,'GET','https://release-assets.githubusercontent.com/signed/App-2.0.0.exe',{}):on.response({statusCode:404}),0)}}}};export const session={fromPartition:(name)=>({fetch:async(u,i)=>m.respond(String(u),i)})};export class BrowserWindow{static getAllWindows(){return []}};export const dialog={showMessageBox:async()=>({response:2}),showErrorBox(){}}`
      : `import {EventEmitter} from 'node:events';const m=globalThis.__updateDownloadFlow;export const autoUpdater=new EventEmitter();autoUpdater.setFeedURL=()=>autoUpdater.removeAllListeners();autoUpdater.checkForUpdates=async()=>({updateInfo:{version:'2.0.0',files:[m.file]}});autoUpdater.getOrCreateDownloadHelper=async()=>({cacheDir:m.cacheDir,clear:async()=>{}});autoUpdater.downloadUpdate=async()=>{m.downloads++;m.cachedAtDownload=m.hasCached();autoUpdater.emit('update-downloaded',{version:'2.0.0',downloadedFile:m.cacheDir+'/pending/App-2.0.0.exe',files:[m.file]})};` }))
  } }
  model.hasCached = () => existsSync(join(cacheDir, 'pending', 'App-2.0.0.exe'))
  const { registerAppUpdate } = await compile('src/main/app-update.ts', { plugins: [host] })
  const flow = async () => {
    await rm(cacheDir, { recursive: true, force: true })
    await mkdir(cacheDir, { recursive: true })
    await writeFile(join(cacheDir, 'installer.exe'), before)
    await writeFile(join(directory, 'update-preferences.json'), JSON.stringify({ automatic: true, autoInstallShown: true }))
    model.downloads = 0
    model.fetched = []
    model.lookups = []
    const verified = []
    const ipc = new Map()
    registerAppUpdate({ handle: (channel, fn) => ipc.set(channel, fn) }, () => false, async () => false, async () => null, { verifyDownload: async (update) => { verified.push(update); return null } })
    for (let i = 0; i < 400; i++) {
      const status = await ipc.get('yan:update:status')()
      if (status.phase === 'downloaded' || status.phase === 'error') return { status, verified }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('更新流程没有走完')
  }
  model.serve = true
  const fast = await flow()
  ok(fast.status.phase === 'downloaded' && model.downloads === 1 && model.cachedAtDownload && fast.verified.length === 1 && fast.verified[0].version === '2.0.0', '多连接下载完仍交给 electron-updater 核对，再做签名校验')
  ok(model.fetched.some((url) => url.endsWith('/download/v1.0.0/App-1.0.0.exe.blockmap')) && model.lookups.join() === 'https://github.com/Yu-DaTouX/Inkstone/releases/download/v2.0.0/App-2.0.0.exe' && model.fetched.filter((url) => !url.endsWith('.blockmap')).every((url) => url === 'https://release-assets.githubusercontent.com/signed/App-2.0.0.exe') && model.fetched.filter((url) => url.endsWith('.blockmap')).every((url) => url.startsWith('https://github.com/Yu-DaTouX/Inkstone/releases/download/')), '只从自己的发布页出发，跳转只查一次，旧版 blockmap 地址正确', JSON.stringify({ lookups: model.lookups, fetched: model.fetched }))
  ok((await stat(join(cacheDir, 'pending', 'App-2.0.0.exe'))).size === after.length, '安装包放在 electron-updater 认得的位置')
  model.serve = false
  const slow = await flow()
  ok(slow.status.phase === 'downloaded' && model.downloads === 1 && !model.cachedAtDownload && slow.verified.length === 1, '多连接下载不成时照旧由 electron-updater 下载并校验签名')
  delete globalThis.__updateDownloadFlow
})

import './lib/test-isolate.mjs'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'
import { keygen, readPublicKeys, signRelease, signatureMessage, verifyRelease } from './update-signing.mjs'

const host = {
  name: 'update-signature-host',
  setup(b) {
    b.onResolve({ filter: /^(electron|electron-updater)$/ }, ({ path }) => ({ path, namespace: 'sig-host' }))
    b.onLoad({ filter: /.*/, namespace: 'sig-host' }, ({ path }) => ({
      loader: 'js',
      contents: path === 'electron'
        ? `const m=globalThis.__updateSignature;export const app={getVersion:()=>m.current,getPath:()=>m.directory,get isPackaged(){return true}};export const net={fetch:async(url)=>{m.fetches.push(url);if(url.endsWith('.sig'))return m.sigResponse??{ok:true,status:200,text:async()=>m.sig};return {ok:true,json:async()=>m.release}}};export class BrowserWindow{static getAllWindows(){return []}};export const dialog={showMessageBox:async(...args)=>{m.dialogs.push(args.at(-1));return {response:m.dialogResponse}},showErrorBox(){}}`
        : `import {EventEmitter} from 'node:events';const m=globalThis.__updateSignature;export const autoUpdater=new EventEmitter();autoUpdater.setFeedURL=()=>autoUpdater.removeAllListeners();autoUpdater.checkForUpdates=async()=>({updateInfo:{version:m.release.tag_name.slice(1)}});autoUpdater.downloadUpdate=async()=>{autoUpdater.emit('update-downloaded',{version:m.release.tag_name.slice(1),downloadedFile:m.downloadedFile,files:[{url:m.name}],path:m.name})};autoUpdater.quitAndInstall=(...args)=>m.installs.push(args);`
    }))
  }
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms))

await runSuite(import.meta.url, async (ok, compile) => {
  const root = await mkdtemp(join(tmpdir(), 'inkstone-update-signature-'))
  try {
    // 本测试现场生成一次性密钥，不读取也不写入任何真实私钥或仓库里的公钥文件
    const repoKeys = readPublicKeys().join()
    const keysFile = join(root, 'update-public-keys.ts')
    await writeFile(keysFile, 'export const UPDATE_PUBLIC_KEYS: readonly string[] = []\n')
    const keyPath = join(root, 'keys', 'update-signing-key.pem')
    const made = keygen({ keyPath, publicKeysFile: keysFile })
    const publicKeys = readPublicKeys(keysFile)
    ok(publicKeys.length === 1 && publicKeys[0] === made.publicKey && existsSync(keyPath), 'keygen 把私钥写到指定位置，把公钥追加进公钥列表')
    let refusedOverwrite = false
    try { keygen({ keyPath, publicKeysFile: keysFile }) } catch { refusedOverwrite = true }
    ok(refusedOverwrite && readPublicKeys(keysFile).length === 1, '私钥已存在时不覆盖')
    let refusedRepo = false
    try { keygen({ keyPath: resolve('update-signing-key.pem'), publicKeysFile: keysFile }) } catch { refusedRepo = true }
    ok(refusedRepo && !existsSync(resolve('update-signing-key.pem')), '拒绝把私钥放进仓库')
    ok(readPublicKeys().join() === repoKeys, '测试不改仓库里的公钥列表')

    const release = join(root, 'release')
    const name = 'Inkstone-0.3.3-win-1-setup.exe'
    const installer = join(release, name)
    await import('node:fs/promises').then(({ mkdir }) => mkdir(release, { recursive: true }))
    await writeFile(installer, Buffer.from('fake installer bytes '.repeat(1000)))
    const sha512 = createHash('sha512').update(await readFile(installer)).digest('base64')
    await writeFile(join(release, 'latest.yml'), `version: 0.3.3\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: 21000\npath: ${name}\nsha512: ${sha512}\nreleaseDate: '2026-12-11T00:00:00.000Z'\n`)
    const signed = signRelease(release, { keyPath, publicKeys })
    ok(signed.name === name && existsSync(`${installer}.sig`), 'sign 为 latest.yml 指向的安装包生成 .sig')
    ok(verifyRelease(release, publicKeys).name === name, 'verify 用公钥列表校验通过')
    const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    let refusedUnknown = false
    try { signRelease(release, { keyPath, publicKeys: [other] }) } catch { refusedUnknown = true }
    ok(refusedUnknown, '私钥对应的公钥不在列表里时拒绝签名')

    const app = await compile('src/main/update-signature.ts')
    const signature = await readFile(`${installer}.sig`, 'utf8')
    ok(app.updateSignatureMessage('0.3.3', name, sha512) === signatureMessage('0.3.3', name, sha512), '程序和签名脚本对签名内容的格式一致')
    const check = (overrides = {}) => app.updateFileProblem({ file: installer, version: '0.3.3', name, signature, publicKeys, ...overrides })
    ok(await check() === null, '程序用内置公钥校验通过')
    ok(await check({ version: '0.3.4' }) !== null, '签名绑定版本号，换版本不通过')
    ok(await check({ name: 'Inkstone-0.3.3-win-2-portable.exe' }) !== null, '签名绑定文件名，换文件不通过')
    ok(await check({ publicKeys: [other] }) !== null, '别的公钥不通过')
    ok(await check({ publicKeys: [] }) !== null, '没有内置公钥时一律拒绝')
    ok(await check({ signature: Buffer.alloc(64).toString('base64') }) !== null && await check({ signature: 'not base64!' }) !== null && await check({ signature: '' }) !== null, '伪造、损坏或缺失的签名不通过')
    ok(await check({ name: '../evil.exe' }) !== null, '带路径的安装包名不通过')
    const tampered = join(root, 'tampered.exe')
    await copyFile(installer, tampered)
    await writeFile(tampered, 'x', { flag: 'a' })
    ok(await check({ file: tampered }) !== null, '安装包被改动后不通过')

    const lockedPath = join(root, 'locked', 'key.pem')
    const locked = keygen({ keyPath: lockedPath, publicKeysFile: keysFile, passphrase: 'pass phrase' })
    let needsPass = false
    try { signRelease(release, { keyPath: lockedPath, publicKeys: readPublicKeys(keysFile) }) } catch { needsPass = true }
    ok(needsPass && signRelease(release, { keyPath: lockedPath, passphrase: 'pass phrase', publicKeys: readPublicKeys(keysFile) }).fingerprint === locked.fingerprint, '加了密码的私钥要用密码才能签名；换密钥时新公钥追加在旧公钥后面')

    // 程序里的更新流程（上面用第二把密钥重签过，这里换回第一把）
    signRelease(release, { keyPath, publicKeys })
    const model = { directory: join(root, 'user'), current: '0.3.2', release: { tag_name: 'v0.3.3', assets: [{ name: 'latest.yml' }], html_url: '' }, name, downloadedFile: installer, sig: await readFile(join(release, `${name}.sig`), 'utf8'), fetches: [], dialogs: [], dialogResponse: 2, installs: [] }
    await import('node:fs/promises').then(({ mkdir }) => mkdir(model.directory, { recursive: true }))
    globalThis.__updateSignature = model
    const mod = await compile('src/main/app-update.ts', { plugins: [host] })
    const exits = []
    const launch = async (options, automatic = true) => {
      await rm(join(model.directory, 'update-preferences.json'), { force: true })
      if (!automatic) await writeFile(join(model.directory, 'update-preferences.json'), JSON.stringify({ automatic: false }))
      model.fetches = []
      model.dialogs = []
      const handlers = new Map()
      const control = mod.registerAppUpdate({ handle: (channel, fn) => handlers.set(channel, fn) }, () => false, async (source) => { exits.push(source); return true }, async () => ({ path: 'b' }), options)
      const call = (channel, ...args) => handlers.get(`yan:update:${channel}`)(...args)
      const deadline = Date.now() + 10_000
      let status = await call('status')
      if (!automatic) {
        await call('check')
        status = await call('download', '0.3.3')
      }
      while (Date.now() < deadline && !['downloaded', 'error'].includes(status.phase)) {
        await wait(10)
        status = await call('status')
      }
      await wait(30)
      return { call, control, status: await call('status') }
    }

    const noKeys = await launch()
    ok(noKeys.status.phase === 'error' && noKeys.status.failedStage === 'download' && ['nokey', 'mismatch'].includes(noKeys.status.signature) && model.dialogs.length === 0, '没有内置公钥的版本拒绝安装自动下载的更新，也不弹安装提示', JSON.stringify(noKeys.status))
    ok(!(await noKeys.control.prepareInstallOnQuit()).install && model.installs.length === 0, '校验没通过时退出也不安装')
    ok((await noKeys.call('install')).ok === false, '校验没通过时设置里也不能安装')

    const good = await launch({ publicKeys })
    const sigUrl = `https://github.com/Yu-DaTouX/Inkstone/releases/download/v0.3.3/${name}.sig`
    ok(good.status.phase === 'downloaded' && model.fetches.includes(sigUrl), '从同一个发布页取 .sig，用内置公钥校验通过后才算下载完成', JSON.stringify({ status: good.status, fetches: model.fetches }))
    ok(model.dialogs.length === 0 && good.status.introducing === true, '自动更新校验通过后不弹窗，先等界面告知一次')
    ok(!(await good.control.prepareInstallOnQuit()).install && model.installs.length === 0, '还没告知过用户时，退出不安装')
    const prefs = JSON.parse(await readFile(join(model.directory, 'update-preferences.json'), 'utf8'))
    ok(prefs.pending === '0.3.3' && prefs.autoInstallShown === undefined, '记下待装版本，但没有记成已告知')

    model.sig = Buffer.alloc(64, 1).toString('base64')
    const forged = await launch({ publicKeys })
    ok(forged.status.phase === 'error' && forged.status.signature === 'mismatch' && /对不上/.test(forged.status.error) && model.dialogs.length === 0, '签名对不上时拒绝安装，说明可能被改动，不弹安装提示')
    model.sigResponse = { ok: false, status: 404, text: async () => '' }
    const missing = await launch({ publicKeys })
    ok(missing.status.phase === 'error' && missing.status.signature === 'missing' && /还没发布/.test(missing.status.error) && /404/.test(missing.status.errorDetail), '发布页没有 .sig 时拒绝安装，说明是校验文件还没发布', JSON.stringify(missing.status))
    for (const { call, control, status } of [forged, missing]) {
      const version = '0.3.3'
      const retry = await call('download', version)
      const later = await call('installLater', version, true)
      const manual = await call('install', version)
      const quit = await control.prepareInstallOnQuit()
      ok(retry.phase === 'error' && retry.signature === status.signature && !later.scheduled && !manual.ok &&
        !quit.install && !control.pendingVersion() && !control.installAfterShutdown() && !exits.length && !model.installs.length,
        `签名 ${status.signature}：指定正确版本也不能直接重试、预约、手动安装或退出安装`)
    }
    delete model.sigResponse
    model.sig = await readFile(join(release, `${name}.sig`), 'utf8')

    const told = await launch({ publicKeys })
    await told.call('installLater', '0.3.3', true)
    const shown = JSON.parse(await readFile(join(model.directory, 'update-preferences.json'), 'utf8'))
    ok(shown.autoInstallShown === true && (await told.control.prepareInstallOnQuit()).install, '告知过之后，退出时备份并安装')
    told.control.cancelInstallPreparation()

    model.dialogResponse = 2
    const declined = await launch({ publicKeys }, false)
    ok(model.dialogs.length === 1 && model.dialogs[0].buttons.length === 3, '关掉自动更新时，校验通过后先问要不要安装')
    ok(!(await declined.control.prepareInstallOnQuit()).install && model.installs.length === 0, '选「以后再说」后普通退出不安装')

    model.dialogResponse = 1
    const later = await launch({ publicKeys }, false)
    ok((await later.control.prepareInstallOnQuit()).install, '选「退出时安装」后，退出时备份并安装')
    later.control.cancelInstallPreparation()

    model.dialogResponse = 0
    exits.length = 0
    await launch({ publicKeys }, false)
    await wait(400)
    ok(exits.join(',') === 'manual', '选「现在重启安装」走和设置里点安装一样的备份加重启流程', exits.join(','))
  } finally {
    delete globalThis.__updateSignature
    await rm(root, { recursive: true, force: true })
  }
})

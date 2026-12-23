import { runSuite } from './lib/test-suite.mjs'
import { testModulePlugin } from './lib/test-module-stubs.mjs'

const ELECTRON_STUB = `
export const app = {
  getLocale: () => 'zh-CN',
  getPath: () => process.env.YAN_TEST_DOCS_PATH
}
`

export async function runSettingsStoreTests(ok) {
  const { mkdtemp, mkdir, readFile, writeFile, rename, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join, parse } = await import('node:path')
  const { pathToFileURL } = await import('node:url')
  const temp = await mkdtemp(join(tmpdir(), 'yan-settings-store-'))
  process.env.YAN_PI_DIR = join(temp, 'pi')
  process.env.YAN_DATA_DIR = join(temp, 'data')
  process.env.YAN_TEST_DOCS_PATH = join(temp, 'documents')
  await mkdir(process.env.YAN_TEST_DOCS_PATH, { recursive: true })

  const { build } = await import('../node_modules/esbuild/lib/main.js')
  const outfile = join(temp, 'settings.mjs')
  await build({
    entryPoints: ['src/main/settings.ts'],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    plugins: [
      testModulePlugin('settings-electron-stub', {
        namespace: "settings-stub",
        imports: [[/^electron$/, 'electron']],
        load: () => ({ contents: ELECTRON_STUB, loader: 'js' })
      })
    ]
  })
  const { getSettings, patchSettings, validateRendererSettingsPatch, updateSettings } = await import(pathToFileURL(outfile).href)

  const FILE = join(temp, 'data', 'desktop.json')

  await mkdir(join(temp, 'data'), { recursive: true })
  const oldPaths = Array.from({ length: 10 }, (_, index) => join(temp, 'workspace-' + index))
  const partial = JSON.stringify({
    cwd: temp,
    recentCwds: [42, {}, null, '  ', ...oldPaths],
    projectNames: { [oldPaths[0]]: 42, [oldPaths[1]]: ' Normal ' }
  })
  await writeFile(FILE, partial)
  const isolated = await import(pathToFileURL(outfile).href + '?partial')
  const recovered = await isolated.getSettings()
  ok(recovered.recentCwds.length === 8 && recovered.recentCwds.every((path) => oldPaths.includes(path)), '启动时过滤异常历史路径再限制最近目录数量')
  ok(recovered.projects.some((p) => p.cwd === oldPaths[0] && p.name === '') && recovered.projects.some((p) => p.cwd === oldPaths[1] && p.name === 'Normal'), '项目名类型损坏时保留有效目录和其他名称')
  ok(recovered.projects.some((p) => p.cwd === oldPaths[9]) && (await readFile(FILE, 'utf8')) === partial, '兼容旧项目列表中较早的目录，启动读取不改写文件')
  const legacy = JSON.stringify({ cwd: temp, desktopPet: { autoStart: true }, desktopPetModel: 'old/model', comfyui: { url: 'http://127.0.0.1:8188' }, comfyModel: 'old', railWidth: 200, toolOrder: ['todo'], liveThinking: true, temperatureByModel: { 'a/b': 2 }, profile: { name: '小研', avatarKind: 'icon', avatarValue: 'x', avatarHue: 120, signedIn: true } })
  await writeFile(FILE, legacy)
  const loadedLegacy = await getSettings()
  ok(!Object.keys(loadedLegacy).some(key => /^(desktopPet|comfy)/i.test(key)), '旧桌宠和 ComfyUI 设置读入即丢弃')
  ok(await readFile(FILE, 'utf8') === legacy, '读取旧插件设置不改写或删除用户磁盘文件')
  ok(!['railWidth', 'toolOrder', 'liveThinking', 'temperatureByModel'].some(key => key in loadedLegacy), '已废弃的旧键读入即丢弃')
  ok(JSON.stringify(loadedLegacy.profile) === JSON.stringify({ name: '小研' }), '旧的头像与登录态字段读入即丢弃，只保留昵称')
  ok(loadedLegacy.density === 'comfortable' && loadedLegacy.sound.enabled === true && loadedLegacy.compressArchivedSessions === undefined, '新用户默认：宽松密度、提示音开、压缩已归档会话开')
  ok((await patchSettings({ compressArchivedSessions: false })).compressArchivedSessions === false && (await patchSettings({ compressArchivedSessions: true })).compressArchivedSessions === undefined, '压缩已归档会话：关闭会记住，重新打开回到默认')
  ok((await patchSettings({ sound: { enabled: false } })).sound.enabled === false && (await patchSettings({ sound: { volume: 0.7 } })).sound.enabled === false, '提示音：用户关闭后不会被默认值改回')
  const popupPatched = await patchSettings({ sound: { popups: { question: false } } })
  ok(popupPatched.sound.popups.question === false && popupPatched.sound.popups.done === true && popupPatched.sound.enabled === false, '弹窗开关逐项保存，不动提示音')
  await writeFile(FILE, JSON.stringify({ cwd: temp, sound: { enabled: false, volume: 0.4, notifications: true, events: { done: true, question: true, error: false } } }))
  const migrated = await (await import(pathToFileURL(outfile).href + '?sound-migrate')).getSettings()
  ok(JSON.stringify(migrated.sound.popups) === JSON.stringify({ done: true, question: true, error: false }), '旧通知设置迁移：提问照旧弹，完成跟事件开关，关掉的出错保持关')

  const first = await patchSettings({ theme: 'light' })
  ok(first.theme === 'light', '正常写入返回新值')
  const onDisk = JSON.parse(await readFile(FILE, 'utf8'))
  ok(onDisk.theme === 'light', '磁盘上真的落了新值')
  ok((await getSettings()).theme === 'light', '后续读取拿到新值')

  ok(validateRendererSettingsPatch({ streamWidth: 960 }).streamWidth === 960, '渲染补丁允许消息流宽度')
  await patchSettings({ streamWidth: 960 })
  ok((await getSettings()).streamWidth === 960 && JSON.parse(await readFile(FILE, 'utf8')).streamWidth === 960, '消息流宽度写盘后读回一致')
  ok((await patchSettings({ streamWidth: 1 })).streamWidth === 480 && (await patchSettings({ streamWidth: 9999 })).streamWidth === 1440, '消息流宽度夹在有效范围内')
  await patchSettings({ streamWidth: undefined })
  ok((await getSettings()).streamWidth === undefined && !('streamWidth' in JSON.parse(await readFile(FILE, 'utf8'))), '恢复默认移除宽度覆盖')

  ok(validateRendererSettingsPatch({ queuePlacement: 'above' }).queuePlacement === 'above' && (await patchSettings({ queuePlacement: 'above' })).queuePlacement === 'above' && JSON.parse(await readFile(FILE, 'utf8')).queuePlacement === 'above', '排队显示位置可改到输入框上方并落盘')
  ok((await patchSettings({ queuePlacement: 'side' })).queuePlacement === undefined && (await patchSettings({ queuePlacement: 'x' })).queuePlacement === undefined, '排队显示位置改回侧边或写入无效值时恢复默认')

  ok((await getSettings()).quotaAutoResume === undefined, '额度用完自动续跑默认关闭')
  ok((await patchSettings({ quotaAutoResume: true })).quotaAutoResume === true, '打开额度用完自动续跑会落盘')
  ok(JSON.parse(await readFile(FILE, 'utf8')).quotaAutoResume === true, '磁盘上保存了自动续跑开关')
  await patchSettings({ quotaAutoResume: false })
  ok((await getSettings()).quotaAutoResume === undefined && !('quotaAutoResume' in JSON.parse(await readFile(FILE, 'utf8'))), '关闭自动续跑恢复默认值')
  ok(validateRendererSettingsPatch({ quotaAutoResume: true }).quotaAutoResume === true, '渲染补丁允许自动续跑开关')

  ok((await getSettings()).closeAction === undefined, '关闭窗口时默认没选过（第一次点 × 会询问）')
  ok(validateRendererSettingsPatch({ closeAction: 'quit' }).closeAction === 'quit', '渲染补丁允许关闭窗口时的选择')
  ok((await patchSettings({ closeAction: 'quit' })).closeAction === 'quit' && JSON.parse(await readFile(FILE, 'utf8')).closeAction === 'quit', '选「退出」会落盘')
  ok((await patchSettings({ closeAction: 'tray' })).closeAction === 'tray', '选「留在托盘」会落盘')
  ok((await patchSettings({ closeAction: 'hide' })).closeAction === undefined, '无效的关闭选择回到未选')

  const prefs = { themeFollowSystem: true, timeFormat: 'h12', renderMath: false, diffIgnoreWhitespace: true, titleInstructions: '  用英文\u0007  ' }
  ok(Object.keys(validateRendererSettingsPatch(prefs)).length === 5, '渲染补丁允许跟随系统、时间格式、公式、空白与标题要求')
  const savedPrefs = await patchSettings(prefs)
  ok(savedPrefs.themeFollowSystem === true && savedPrefs.timeFormat === 'h12' && savedPrefs.renderMath === false && savedPrefs.diffIgnoreWhitespace === true, '新偏好项保存后读回一致')
  ok(savedPrefs.titleInstructions === '用英文', '标题要求去掉首尾空白与控制字符')
  ok((await patchSettings({ titleInstructions: 'x'.repeat(400) })).titleInstructions.length === 300, '标题要求截在 300 字')
  const resetPrefs = await patchSettings({ themeFollowSystem: false, timeFormat: 'bogus', renderMath: true, diffIgnoreWhitespace: false, titleInstructions: '   ' })
  ok(['themeFollowSystem', 'timeFormat', 'renderMath', 'diffIgnoreWhitespace', 'titleInstructions'].every((key) => resetPrefs[key] === undefined), '偏好项关闭或无效值回到默认（不落盘）')

  const project = (extra) => ({ id: 'pin-probe', cwd: temp, name: 'Pin', archived: false, createdAt: 1, updatedAt: 1, ...extra })
  const pinnedOf = async (extra) => (await patchSettings({ projects: [project(extra)] })).projects.find((p) => p.id === 'pin-probe')
  ok((await pinnedOf({ pinned: true })).pinned === true, '项目置顶会保存')
  ok(!('pinned' in (await pinnedOf({ pinned: 'yes' }))) && !('pinned' in (await pinnedOf({ pinned: false }))), '项目置顶只认 true，其他值不写入')

  await rename(FILE, `${FILE}.backup`)
  await mkdir(FILE, { recursive: true })
  let failed = false
  try {
    await patchSettings({ projectNames: { '/probe': 'failing-name' } })
  } catch {
    failed = true
  }
  ok(failed, '写盘失败时 patchSettings 如实抛错（不再假装成功）')
  let readRejected = false
  try { await getSettings() } catch { readRejected = true }
  ok(readRejected, '设置路径是目录等非 ENOENT 读取错误时明确拒绝，不降级为空设置')
  let whitelistRejected = false
  try { validateRendererSettingsPatch({ piBin: 'evil' }) } catch { whitelistRejected = true }
  ok(whitelistRejected, '渲染补丁拒绝 piBin')
  for (const key of ['guardAllowRoots', 'unknown', '__proto__']) {
    let rejected = false
    try { validateRendererSettingsPatch({ [key]: [] }) } catch { rejected = true }
    ok(rejected, `渲染补丁拒绝 ${key}`)
  }

  await rm(FILE, { recursive: true, force: true })
  await rename(`${FILE}.backup`, FILE)
  const broken = JSON.parse(await readFile(FILE, 'utf8'))
  ok(broken.theme === 'light', '磁盘上的旧值没被半截写入破坏', broken.theme)
  const again = await patchSettings({ theme: 'dark' })
  ok(again.theme === 'dark' && JSON.parse(await readFile(FILE, 'utf8')).theme === 'dark', '一次失败不影响后续写入')

  const normalized = await patchSettings({ theme: 'invalid', remoteAccess: { enabled: 'yes', port: -1 } })
  ok(normalized.theme === 'dark' && normalized.remoteAccess.enabled === false, '读写共用清洗，不持久化非法 UI 值')
  const detached = await getSettings()
  detached.profile.name = 'must-not-mutate-cache'
  ok((await getSettings()).profile.name !== detached.profile.name, '设置快照不泄露嵌套缓存引用')
  ok(!!validateRendererSettingsPatch({ lastMainModel: { provider: 'fixture', id: 'model' }, modelFavorites: [] }), '白名单保留模型选择和收藏入口')
  const allowed = join(temp, 'allowed'); await mkdir(allowed)
  const roots = (await patchSettings({ guardAllowRoots: [parse(temp).root, 'relative', allowed] })).guardAllowRoots
  ok(roots.length === 1 && roots[0] === allowed, '允许普通绝对目录，拒绝磁盘根及相对路径')
  await Promise.all([
    updateSettings((current) => ({ projectNames: { ...current.projectNames, one: 'One' } })),
    updateSettings((current) => ({ projectNames: { ...current.projectNames, two: 'Two' } }))
  ])
  const concurrent = await getSettings()
  ok(concurrent.projectNames.one === 'One' && concurrent.projectNames.two === 'Two', '串行读改写保留并发字段更新')
  const saved = await readFile(FILE, 'utf8')
  for (const content of ['{broken', 'null', '[]']) {
    await writeFile(FILE, content)
    const { readdir } = await import('node:fs/promises')
    const { dirname, basename } = await import('node:path')
    const before = new Set(await readdir(dirname(FILE)))
    let healed = false
    try { healed = (await patchSettings({ theme: 'light' })).theme === 'light' } catch { healed = false }
    const backups = (await readdir(dirname(FILE))).filter((name) => !before.has(name) && name.startsWith(`${basename(FILE)}.corrupt-`))
    const kept = backups.length === 1 && await readFile(join(dirname(FILE), backups[0]), 'utf8') === content
    ok(healed && kept && JSON.parse(await readFile(FILE, 'utf8')).theme === 'light', '损坏 JSON 或结构先备份原文件，再用默认设置继续')
  }
  await writeFile(FILE, saved)
  await patchSettings({ theme: 'dark' })
  await writeFile(FILE, JSON.stringify({ cwd: temp, permissionMode: 'danger' }))
  await patchSettings({ theme: 'dark' })
  ok((await getSettings()).guardOutsideWrites === true, '新设置文件没有该项时，写入项目之外默认确认')
  await writeFile(FILE, JSON.stringify({ cwd: temp, permissionMode: 'danger', guardOutsideWrites: false }))
  await patchSettings({ theme: 'dark' })
  ok((await getSettings()).guardOutsideWrites === false, '老用户已存的关闭值保持不变')

  const sealOut = join(temp, 'guard-seal.mjs')
  await build({ entryPoints: ['src/main/settings-guard-seal.ts'], outfile: sealOut, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent', plugins: [{ name: 'seal-electron-stub', setup(b) { b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'seal-stub' })); b.onLoad({ filter: /.*/, namespace: 'seal-stub' }, () => ({ contents: ELECTRON_STUB, loader: 'js' })) } }] })
  const { trustedGuardFields, electronGuardSealStore } = await import(pathToFileURL(sealOut).href)
  const sealed = { permissionMode: 'all', guardOutsideWrites: true, guardAllowRoots: ['/a'] }
  const same = trustedGuardFields(sealed, sealed)
  ok(same.permissionMode === 'all' && same.guardOutsideWrites && same.guardAllowRoots.join() === '/a', '封签与文件一致时原样采用')
  const weakened = trustedGuardFields({ permissionMode: 'all', guardOutsideWrites: false, guardAllowRoots: ['/a', '/b'] }, { ...sealed, permissionMode: 'danger' })
  ok(weakened.permissionMode === 'danger' && weakened.guardOutsideWrites && weakened.guardAllowRoots.join() === '/a', '文件被改宽松时按封签恢复')
  const stricter = trustedGuardFields({ permissionMode: 'danger', guardOutsideWrites: true, guardAllowRoots: [] }, { permissionMode: 'all', guardOutsideWrites: false, guardAllowRoots: ['/a'] })
  ok(stricter.permissionMode === 'danger' && stricter.guardOutsideWrites && stricter.guardAllowRoots.length === 0, '文件被改得更严格时接受')
  const forged = trustedGuardFields({ ...sealed, permissionMode: 'open' }, sealed)
  ok(forged.permissionMode === 'all', '设置文件被改成全部放开时按封签退回第二档')
  ok(trustedGuardFields({ ...sealed, permissionMode: 'open' }, { ...sealed, permissionMode: 'open' }).permissionMode === 'open', '用户自己选的全部放开原样采用')
  const unsealed = trustedGuardFields({ permissionMode: 'all', guardOutsideWrites: false, guardAllowRoots: ['/a'] }, null)
  ok(unsealed.permissionMode === 'danger' && unsealed.guardOutsideWrites === true && unsealed.guardAllowRoots.length === 0, '封签缺失或解不开时三项都回到默认，不接受文件里放宽的值')
  ok(await electronGuardSealStore() === null, '没有系统加密时不启用封签')

  // 桩里故意不给同步接口：Electron 46 起它们不存在，封签不能因此悄悄失效
  const cipher = globalThis.__sealCipher = {
    available: async () => true,
    encrypt: async (text) => Buffer.from([...Buffer.from(text, 'utf8')].map((byte) => byte ^ 0x5a)),
    decrypt: async (data) => ({ shouldReEncrypt: false, result: Buffer.from([...data].map((byte) => byte ^ 0x5a)).toString('utf8') })
  }
  const asyncStub = `export const app = { whenReady: async () => undefined, getPath: () => ${JSON.stringify(temp)} }
    const c = globalThis.__sealCipher
    export const safeStorage = { isAsyncEncryptionAvailable: () => c.available(), encryptStringAsync: (text) => c.encrypt(text), decryptStringAsync: (data) => c.decrypt(data) }`
  const asyncOut = join(temp, 'guard-seal-async.mjs')
  await build({ entryPoints: ['src/main/settings-guard-seal.ts'], outfile: asyncOut, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent', plugins: [{ name: 'seal-async-stub', setup(b) { b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'seal-async' })); b.onLoad({ filter: /.*/, namespace: 'seal-async' }, () => ({ contents: asyncStub, loader: 'js' })) } }] })
  const portable = { dir: process.env.PORTABLE_EXECUTABLE_DIR, file: process.env.PORTABLE_EXECUTABLE_FILE }
  delete process.env.PORTABLE_EXECUTABLE_DIR
  delete process.env.PORTABLE_EXECUTABLE_FILE
  try {
    const asyncSeal = await import(pathToFileURL(asyncOut).href)
    const store = await asyncSeal.electronGuardSealStore()
    ok(store !== null, '只有异步加密接口时仍启用封签')
    ok(await store.read() === null, '封签文件不存在时读出空')
    await store.write(sealed)
    ok(!(await readFile(join(temp, 'guard-seal.bin'), 'utf8')).includes('permissionMode'), '封签落盘的是密文')
    ok(JSON.stringify(await store.read()) === JSON.stringify(sealed), '封签写入后原样读回')
    cipher.decrypt = async () => { throw new Error('key changed') }
    ok(await store.read() === null, '封签解不开时读出空，由调用方退回默认')
    cipher.available = async () => { throw new Error('keyring offline') }
    ok(await asyncSeal.electronGuardSealStore() === null, '查询加密可用性失败按不可用处理')
  } finally {
    delete globalThis.__sealCipher
    if (portable.dir !== undefined) process.env.PORTABLE_EXECUTABLE_DIR = portable.dir
    if (portable.file !== undefined) process.env.PORTABLE_EXECUTABLE_FILE = portable.file
  }
  await rm(temp, { recursive: true, force: true })
}

await runSuite(import.meta.url, async (ok) => {
  await runSettingsStoreTests(ok)
})

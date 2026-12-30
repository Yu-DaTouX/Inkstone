import { runSuite } from './lib/test-suite.mjs'
import fsPromises, { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildTest } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile, { tempDir, withEnv }) => {
  const buildDir = await tempDir('inkstone-settings-build-')
  const settingsFile = join(buildDir, 'settings.mjs')
  await buildTest('src/main/settings.ts', settingsFile, { packages: 'external', electron: true })
  const baseUrl = pathToFileURL(settingsFile).href
  let seq = 0
  const freshSettings = () => import(`${baseUrl}?i=${++seq}`)

  const withIsolated = async (fn) => {
    const root = await tempDir('inkstone-settings-')
    const dataDir = join(root, 'data')
    const piDir = join(root, 'pi')
    await mkdir(dataDir, { recursive: true })
    await mkdir(piDir, { recursive: true })
    return withEnv({ YAN_DATA_DIR: dataDir, YAN_PI_DIR: piDir }, () => fn({ root, dataDir, piDir, file: join(dataDir, 'desktop.json') }))
  }

  await withIsolated(async ({ file }) => {
    const { getSettings, patchSettings, validateRendererSettingsPatch } = await freshSettings()
    const slot = 'openai-codex-1-' + 'a'.repeat(24)
    ok(!(await getSettings()).codexBadges, '旧设置默认显示账号编号')
    const save = (value) => patchSettings(validateRendererSettingsPatch({ codexBadges: value }))
    await save({ [slot]: { text: ' \n👩🏽‍💻\u0000中AB ', color: 'blue', email: 'fake@example.test' }, 'chatgpt:private': { text: 'x', color: 'red' } })
    const stored = JSON.parse(await readFile(file, 'utf8')).codexBadges
    ok(JSON.stringify(stored) === JSON.stringify({ [slot]: { text: '👩🏽‍💻中', color: 'blue' } }), '主进程按字素截断并丢弃控制字符、非匿名键和额外字段')
    ok((await (await freshSettings()).getSettings()).codexBadges[slot].text === '👩🏽‍💻中', '重读设置保留同一实例角标')
    ok((await save({ [slot]: { text: '  ', color: 'green' } })).codexBadges[slot].text === '', '仅设底色时保留编号')
    for (const value of [null, [], { [slot]: null }, { [slot]: { text: 1, color: 'blue' } }, { [slot]: { text: 'xx', color: 'url(x)' } }, { [slot]: { text: ' ', color: 'default' } }]) {
      ok(!(await save(value)).codexBadges, '清空或损坏的角标回退到编号')
    }
  })

  // 1. streamLoopAutoContinue
  await withIsolated(async ({ file }) => {
    const { getSettings, patchSettings, validateRendererSettingsPatch } = await freshSettings()
    ok((await getSettings()).streamLoopAutoContinue !== false, 'streamLoopAutoContinue defaults enabled')
    ok((await patchSettings({ streamLoopAutoContinue: false })).streamLoopAutoContinue === false, 'literal false stays disabled')
    for (const raw of [true, undefined, null, 'false', 0, {}, []]) {
      ok((await patchSettings({ streamLoopAutoContinue: raw })).streamLoopAutoContinue !== false, `streamLoopAutoContinue normalizes ${JSON.stringify(raw)}`)
    }
    const off = validateRendererSettingsPatch({ streamLoopAutoContinue: false })
    ok(off.streamLoopAutoContinue === false, 'streamLoopAutoContinue renderer allow-listed')
    await patchSettings({ autoArchiveDays: 7 })
    const disabled = await patchSettings(off)
    ok(disabled.streamLoopAutoContinue === false && disabled.autoArchiveDays === 7, 'streamLoopAutoContinue disabled preserves unrelated settings')
    ok(JSON.parse(await readFile(file, 'utf8')).streamLoopAutoContinue === false, 'streamLoopAutoContinue false persisted')
    const enabled = await patchSettings(validateRendererSettingsPatch({ streamLoopAutoContinue: true }))
    const diskOn = JSON.parse(await readFile(file, 'utf8'))
    ok(enabled.streamLoopAutoContinue !== false && diskOn.streamLoopAutoContinue !== false && diskOn.autoArchiveDays === 7, 'streamLoopAutoContinue re-enabled preserves other settings')
  })

  // 2. promptSuggestions migration & promptSuggestionsLocal
  for (const [tag, disk, expect, label] of [
    ['legacy-off', { wrapUpCard: false }, false, '旧版关掉收尾决策卡：升级后预测下一句同样关闭'],
    ['legacy-on', { wrapUpCard: true }, undefined, '旧版开着决策卡：预测下一句默认开启'],
    ['fresh', {}, undefined, '新安装：预测下一句默认开启'],
    ['explicit-on', { wrapUpCard: false, promptSuggestions: true }, undefined, '明确打开新开关不被旧关闭覆盖']
  ]) {
    await withIsolated(async ({ file }) => {
      await writeFile(file, JSON.stringify(disk))
      const { getSettings, patchSettings } = await freshSettings()
      const settings = await getSettings()
      ok(settings.promptSuggestions === expect && !('wrapUpCard' in settings), label)
      if (tag === 'legacy-off') {
        await patchSettings({ theme: 'dark' })
        const saved = JSON.parse(await readFile(file, 'utf8'))
        ok(saved.promptSuggestions === false && !('wrapUpCard' in saved), '写回磁盘把关闭状态落到新键并删旧键')
      }
    })
  }
  await withIsolated(async ({ file }) => {
    await writeFile(file, JSON.stringify({ promptSuggestionsLocal: 'yes' }))
    const { getSettings, patchSettings } = await freshSettings()
    ok((await getSettings()).promptSuggestionsLocal === undefined, '本地模型预测开关只认 true')
    ok((await patchSettings({ promptSuggestionsLocal: true })).promptSuggestionsLocal === true, 'promptSuggestionsLocal 打开后读到开启')
    ok(JSON.parse(await readFile(file, 'utf8')).promptSuggestionsLocal === true, 'promptSuggestionsLocal 落盘')
    await patchSettings({ suggestionInk: 'purple' })
    ok(JSON.parse(await readFile(file, 'utf8')).suggestionInk === 'purple', '荧光笔配色落盘')
    ok((await patchSettings({ suggestionInk: 'green' })).suggestionInk === undefined, '绿色回到默认')
    ok((await patchSettings({ suggestionInk: 'unknown' })).suggestionInk === undefined, '未知颜色不进入渲染层')
    const off = await patchSettings({ promptSuggestionsLocal: false })
    ok(off.promptSuggestionsLocal === undefined && !('promptSuggestionsLocal' in JSON.parse(await readFile(file, 'utf8'))), 'promptSuggestionsLocal 关掉回到默认')
  })

  // 3. asciiBackground persistence & renderer whitelist
  await withIsolated(async ({ file }) => {
    const readDisk = async () => JSON.parse(await readFile(file, 'utf8'))
    const { getSettings, patchSettings, validateRendererSettingsPatch } = await freshSettings()
    let accepted = false
    try { validateRendererSettingsPatch({ asciiBackground: false }); accepted = true } catch {}
    ok(accepted, '渲染补丁白名单放行 asciiBackground')
    let rejected = false
    try { validateRendererSettingsPatch({ piBin: 'evil' }) } catch { rejected = true }
    ok(rejected, '白名单拒绝 piBin')
    ok((await getSettings()).asciiBackground === undefined, '缺省不写 asciiBackground')
    ok((await patchSettings({ asciiBackground: false })).asciiBackground === false && (await readDisk()).asciiBackground === false, 'asciiBackground 关掉并落盘')
    ok((await (await freshSettings()).getSettings()).asciiBackground === false, '重启后仍读到 asciiBackground=false')
    await patchSettings({ theme: 'light' })
    const afterTheme = await readDisk()
    ok(afterTheme.asciiBackground === false && afterTheme.theme === 'light', '改其它字段保留 asciiBackground=false')
    ok((await patchSettings({ asciiBackground: true })).asciiBackground === undefined && (await readDisk()).asciiBackground === undefined, '明确打开回落缺省并删键')
    ok((await patchSettings({ asciiBackground: 'yes' })).asciiBackground === undefined && (await readDisk()).asciiBackground === undefined, '脏值不落盘')
    const third = await freshSettings()
    ok((await third.getSettings()).asciiBackground === undefined, '新实例读到缺省')
    await third.patchSettings({ asciiBackground: false })
    ok((await third.getSettings()).asciiBackground === false && (await readDisk()).asciiBackground === false, '新实例写入 false 落盘')
  })

  // 4. concurrent corrupt-file healing
  await withIsolated(async ({ dataDir, file }) => {
    const { getSettings, patchSettings } = await freshSettings()
    const realRead = fsPromises.readFile
    let waiting = []
    fsPromises.readFile = async (path, ...rest) => {
      const text = await realRead(path, ...rest)
      if (String(path) !== file) return text
      await new Promise((release) => {
        waiting.push(release)
        if (waiting.length >= 2) { const all = waiting; waiting = []; for (const fn of all) fn() }
        else setTimeout(() => { const all = waiting; waiting = []; for (const fn of all) fn() }, 150)
      })
      return text
    }
    syncBuiltinESMExports()
    try {
      const backups = async () => (await readdir(dataDir)).filter((name) => name.startsWith('desktop.json.corrupt-'))
      await writeFile(file, '{ broken', 'utf8')
      const results = await Promise.all([getSettings(), getSettings(), getSettings()])
      ok(results.every((v) => v && typeof v.cwd === 'string'), '并发三次 getSettings 读坏文件都成功')
      const names = await backups()
      ok(names.length === 1 && (await readFile(join(dataDir, names[0]), 'utf8')) === '{ broken', '坏文件只备份一次且原文保留')
      ok(results[0] !== results[1] && results[0].profile !== results[1].profile, '并发调用各拿独立快照')
      results[0].profile.name = 'mutated'
      ok((await getSettings()).profile.name !== 'mutated', '修改返回值不污染缓存')
      await writeFile(file, '[]', 'utf8')
      const patched = await Promise.all([patchSettings({ theme: 'light' }), getSettings()])
      ok(patched[0].theme === 'light' && patched[1] && (await backups()).length === 2, '读修复与补丁并发只备份一次')
      ok(JSON.parse(await readFile(file, 'utf8')).theme === 'light', '补丁已落盘')
    } finally {
      fsPromises.readFile = realRead
      syncBuiltinESMExports()
    }
  })

  // 5. project auto-trust boundary
  await withIsolated(async ({ dataDir, piDir }) => {
    const { trustStatus } = await compile('src/main/project-trust.ts', { electron: true })
    const { patchSettings } = await freshSettings()
    const projects = ['enabled', 'disabled', 'ask', 'never', 'always'].map((id) => ({ id, cwd: join(dataDir, id), name: id }))
    for (const p of projects) await mkdir(p.cwd, { recursive: true })
    const table = JSON.stringify({ [projects[0].cwd]: true, [projects[1].cwd]: false })
    const trustFile = join(piDir, 'trust.json')
    await writeFile(trustFile, table)
    for (const [i, mode] of ['ask', 'never', 'always'].entries()) {
      await writeFile(join(piDir, 'settings.json'), JSON.stringify({ defaultProjectTrust: mode }))
      const added = projects[i + 2]
      await patchSettings({ projects: projects.slice(0, i + 3), cwd: added.cwd })
      const reloaded = await (await freshSettings()).getSettings()
      ok(reloaded.projects.some((entry) => entry.cwd === added.cwd), `${mode}：添加项目后可重新读取`)
      const status = await trustStatus(added.cwd)
      ok(status.entry === null && status.trusted === (mode === 'always'), `${mode}：未表态目录只遵循默认策略`)
      ok((await trustStatus(projects[0].cwd)).trusted && !(await trustStatus(projects[1].cwd)).trusted, `${mode}：保留已有明确决定`)
      ok((await readFile(trustFile, 'utf8')) === table, `${mode}：列入项目不修改信任表`)
    }
    const startup = await readFile('src/main/index.ts', 'utf8')
    ok(!/\b(?:onProjectsAdded|trustProjectFolders)\b/.test(startup), '启动或添加项目时不安装旧版自动信任钩子')
  })
})

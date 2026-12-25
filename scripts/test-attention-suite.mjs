import { runSuite } from './lib/test-suite.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'
import { withTestDir } from './lib/test-env.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'

await runSuite(import.meta.url, async (ok, compile) => {
  // attention-notice
  {
    await withTestDir('inkstone-attention-notice-', async (root) => {
      const outfile = join(root, 'attention-notice.mjs')
      const notices = await importTestOutput({ entryPoints: ['src/main/attention-notice.ts'], outfile, logLevel: 'silent' })

      const made = []
      const opened = []
      const make = (options) => {
        const listeners = {}
        const handle = {
          options,
          shown: false,
          closed: false,
          on(event, listener) {
            listeners[event] = listener
          },
          show() {
            handle.shown = true
          },
          close() {
            handle.closed = true
            listeners.close?.()
          },
          click() {
            listeners.click?.()
          }
        }
        made.push(handle)
        return handle
      }
      const center = notices.createAttentionNotices(make, (link) => opened.push(link ?? null))

      center.show({ key: 'session:a', title: '需要你确认 · 修复', body: '删除 dist', link: { action: 'session', sessionId: 'a' } })
      assert.equal(made.length, 1)
      assert.equal(made[0].shown, true, '通知弹出')
      assert.equal(made[0].options.silent, true, '系统通知一律静音，提示音由应用负责')

      center.show({ key: 'session:a', title: '回合完成 · 修复', body: '已完成' })
      assert.equal(made[0].closed, true, '同一会话的新通知替换旧通知')
      assert.equal(made[1].shown, true)

      center.show({ key: 'session:b', title: '回合完成 · 另一个' })
      assert.equal(made[1].closed, false, '不同会话的通知互不替换')
      assert.equal('body' in made[2].options, false, '没有正文时不传空正文')

      made[0].click()
      made[2].click()
      assert.deepEqual(opened, [{ action: 'session', sessionId: 'a' }, null], '点击带目标的通知直达会话，没有目标时只唤起窗口')

      assert.equal(notices.noticeLang('en-US'), 'en')
      assert.equal(notices.noticeLang('zh-CN'), 'zh')
      assert.equal(notices.noticeLang(undefined), 'zh')
      assert.equal(notices.approvalNoticeTitle('zh', '修复精度'), '需要你确认 · 修复精度')
      assert.equal(notices.approvalNoticeTitle('en'), 'Needs your approval', '没有会话名时只写事件')
      assert.deepEqual(notices.terminalNoticeText('en', 'permission', ''), { title: 'Terminal needs approval', body: 'Switch to the terminal to continue' }, '审批类终端通知跟随英文界面')
      assert.equal(notices.terminalNoticeText('zh', undefined, 'npm login').title, '终端在等你')
      assert.equal(notices.terminalNoticeText('zh', 'auth', 'npm login').body, 'npm login')
      console.log('attention-notice: 同会话替换、静音、点击直达与中英文案通过')
    })
    ok(true, "attention-notice")
  }
  // attention-tray-resources
  {
    const { createTrayResources, createTaskbarThrottle } = await compile('src/main/attention/index.ts')
    await withTestDir('yan-tray-resources-', async (root) => {
        const appDir = join(root, 'app')
        const moduleDir = join(root, 'out', 'main', 'chunk')
        const fallbackBuild = join(root, 'out', 'build')
        await mkdir(join(appDir, 'build'), { recursive: true })
        await mkdir(moduleDir, { recursive: true })
        const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png'
        let dark = false
        const warnings = []
        const make = () =>
          createTrayResources({
            appPath: () => appDir,
            moduleDir,
            darkSystem: () => dark,
            createImage: (path) => ({ path: path.replace(/\\/g, '/') }),
            emptyImage: () => ({ empty: true }),
            onWarn: (message) => warnings.push(message)
          })
        const tray = make()
        const tail = (image) => image.path?.split('/').slice(-3).join('/')

        ok(tray.iconPath() === undefined, '没有图标文件时图标路径为空')
        ok(tray.image().empty === true, '没有托盘图与图标时退回空图')
        await writeFile(join(appDir, 'build', iconFile), 'x')
        ok(tray.iconPath() === join(appDir, 'build', iconFile), '图标按平台从应用目录 build 找')
        ok(tail(tray.image()) === `app/build/${iconFile}`, '没有托盘图时退回应用图标')

        await mkdir(join(fallbackBuild, 'tray'), { recursive: true })
        await writeFile(join(fallbackBuild, 'tray', 'tray-on-light.png'), 'x')
        await writeFile(join(fallbackBuild, 'tray', 'tray-on-dark.png'), 'x')
        ok(tray.theme() === 'on-light' && tail(tray.image()) === 'build/tray/tray-on-light.png', '浅色系统用 on-light 托盘图，次选模块目录上两级的 build')
        dark = true
        ok(tray.theme() === 'on-dark' && tail(tray.image()) === 'build/tray/tray-on-dark.png', '深色系统按调用时主题取 on-dark')
        await mkdir(join(appDir, 'build', 'tray'), { recursive: true })
        await writeFile(join(appDir, 'build', 'tray', 'tray-on-dark.png'), 'x')
        ok(tray.image().path.endsWith('app/build/tray/tray-on-dark.png'), '应用目录的托盘图优先')

        ok(tray.assets('running', 'on-dark') === undefined, '加载素材前没有动画帧')
        tray.ensureAssets()
        ok(warnings.length === 1 && warnings[0].includes('manifest.json'), '缺 manifest 时只发一条警告')

        const manifest = {
          version: 1,
          timelines: { running: { frames: [{ durationMs: 80 }] }, waiting: { frames: [{ durationMs: 90 }] } },
          themes: Object.fromEntries(['on-light', 'on-dark'].map((theme) => [theme, {
            static: { idle: `${theme}-idle.png`, running: `${theme}-run.png`, waiting: `${theme}-wait.png` },
            running: [`${theme}-r0.png`],
            waiting: [`${theme}-w0.png`]
          }]))
        }
        await writeFile(join(fallbackBuild, 'tray', 'manifest.json'), JSON.stringify(manifest))
        tray.ensureAssets()
        const running = tray.assets('running', 'on-dark')
        ok(running?.frames.length === 1 && running.frames[0].durationMs === 80 && running.frames[0].image.path.endsWith('build/tray/on-dark-r0.png'), '再次调用会重新加载，素材目录沿用首次计算的候选')
        ok(tray.assets('idle', 'on-light')?.static.path.endsWith('on-light-idle.png'), '静态帧按主题取')

        const fresh = make()
        await writeFile(join(appDir, 'build', 'tray', 'manifest.json'), '{ broken')
        fresh.ensureAssets()
        ok(fresh.assets('running', 'on-dark') === undefined && warnings.at(-1).includes('manifest'), '应用目录 manifest 优先，坏了就不退到次选目录')

        const wait = (ms) => new Promise((done) => setTimeout(done, ms))
        const calls = []
        const refresh = createTaskbarThrottle((force) => calls.push(force), 60)
        refresh()
        ok(calls.length === 1 && calls[0] === false, '首次刷新立即执行')
        refresh()
        refresh()
        ok(calls.length === 1, '间隔内的刷新合并')
        refresh(true)
        ok(calls.length === 2 && calls[1] === true, '强制刷新立即执行')
        refresh()
        await wait(100)
        ok(calls.length === 3 && calls[2] === false, '间隔到后补一次非强制刷新')
        refresh()
        refresh(true)
        await wait(100)
        ok(calls.length === 4 && calls[3] === true, '强制刷新清掉挂起的补刷')
        await wait(10)
        refresh()
        ok(calls.length === 5, '过了间隔再刷新立即执行')
      })
  }
})

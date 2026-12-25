import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'
import { createCountingAssertions } from './lib/test-report.mjs'
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'

await runSuite(import.meta.url, async (ok, compile) => {
  // settings-login-startup
  {
    const { loginStartup } = await compile('src/main/login-startup.ts')
    const runtime = { platform: 'win32', execPath: 'C:\\Program Files\\Inkstone\\砚.exe', env: {} }
    const portable = { ...runtime, execPath: 'C:\\Temp\\Inkstone\\砚.exe', env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Tools', PORTABLE_EXECUTABLE_FILE: 'D:\\Tools\\Inkstone Portable.exe' } }
    const name = 'com.yudatoux.yan'
    const writes = []
    let item
    const app = {
        isPackaged: true,
        getLoginItemSettings({ path }) {
          return { launchItems: [{ name, scope: 'machine', enabled: true }, ...(item?.path === path ? [item] : [])] }
        },
        setLoginItemSettings(options) {
          writes.push(options)
          item = options.openAtLogin ? { name: options.name, path: options.path, scope: 'user', enabled: true } : undefined
        }
      }
    ok(loginStartup(app, undefined, runtime) === false && writes.length === 0, '没有当前用户启动项时默认关闭；读取不写系统设置')
    assert.throws(() => loginStartup(app, 'true', runtime), /Invalid login startup setting/)
    ok(writes.length === 0, '拒绝非布尔参数，不写系统设置')
    ok(loginStartup({ ...app, isPackaged: false }, true, runtime) === null, '开发版不注册启动项')
    ok(loginStartup(app, true, { ...runtime, platform: 'linux' }) === null, '非 Windows 不访问启动项')
    ok(loginStartup(app, true, { ...runtime, env: { YAN_RESTORED_READONLY: '1' } }) === null, '只读恢复窗口不能改启动项')
    ok(loginStartup(app, true, { ...portable, env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Tools' } }) === null && writes.length === 0, '便携版不写入宿主机启动项（无启动器路径）')
    ok(loginStartup(app, true, portable) === null && writes.length === 0, '便携版不写入宿主机启动项（即使有外层启动器路径）')
    ok(loginStartup(app, true, runtime) === true, '开启后重新读取系统状态')
    assert.deepEqual(writes.at(-1), { name, path: runtime.execPath, openAtLogin: true })
    ok(loginStartup(app, true, runtime) === true && writes.length === 1, '重复开启不写系统设置')
    item.enabled = false
    ok(loginStartup(app, undefined, runtime) === false, 'Windows 里停用后读为关闭')
    ok(loginStartup(app, true, runtime) === true && writes.length === 2, '可以从砚内重新开启被 Windows 停用的项目')
    assert.throws(() => loginStartup({ ...app, setLoginItemSettings() {} }, false, runtime), /Windows/)
    ok(loginStartup(app, undefined, runtime) === true, '系统拒绝更改时不报成功')
    ok(loginStartup(app, false, runtime) === false && !item && writes.at(-1).openAtLogin === false, '关闭时移除当前用户的启动项')
  }
  // settings-native-mcp
  {
    await build({ entryPoints: ['src/renderer/src/state/push-consumers.ts', 'src/renderer/src/lib/native-mcp-status.ts'], outdir: 'out/test/settings-native-mcp', bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
    const { consumeQuestionPush } = await import(pathToFileURL('out/test/settings-native-mcp/state/push-consumers.js'))
    const { isNativeMcpStatus } = await import(pathToFileURL('out/test/settings-native-mcp/lib/native-mcp-status.js'))
    const { ok: check, count } = createCountingAssertions("PASS ")
    for (const text of ['No MCP servers configured. Add them to mcp.json.', 'weather: connected, 3 tools (codemode)', 'weather: needs sign-in, run /mcp login weather (direct)', 'config error: invalid server', 'overridden: weather', 'weather: disconnected, reconnects on next call (codemode)']) {
      check(isNativeMcpStatus(text), `识别原生状态：${text}`)
    }
    check(!isNativeMcpStatus('An unrelated extension loaded'), '不吞其它扩展通知')
    function deliver({ pending = true, sessionId = 's1', text = 'weather: connected, 3 tools (codemode)', startupPhase = true } = {}) {
      let state = { nativeMcpStatus: { sessionId: 's1', pending, text: '' }, notices: [], logs: [], startupPhase, settings: null }
      const ctx = { get: () => state, set: patch => { state = { ...state, ...patch } }, t: key => key, alertAttention() {}, pushNotice: (list, type, text, id) => [...list, { type, text, id }] }
      consumeQuestionPush({ ch: 'notify', runtime: { sessionId }, payload: { message: text, notifyType: 'info', id: 'n1' } }, state, ctx)
      return state
    }
    const response = deliver()
    check(response.nativeMcpStatus.text.startsWith('weather:') && !response.nativeMcpStatus.pending, '启动期也将主动查询响应送到设置页')
    check(response.notices.length === 0 && response.logs.length === 0, '主动查询不重复弹通知或降级日志')
    check(deliver({ sessionId: 's2' }).nativeMcpStatus.pending, '其它会话不能覆盖查询结果')
    check(deliver({ text: 'Unrelated notification' }).nativeMcpStatus.pending, '其它通知不能结束查询')
    check(deliver({ pending: false, startupPhase: false }).notices.length === 1, '没有待查询时保留原通知行为')
    check(deliver().nativeMcpStatus.text === deliver().nativeMcpStatus.text, '重复查询同一状态仍能显示，不受通知去重影响')
    ok(true, "settings-native-mcp")
  }
})

import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile) => {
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
  ok(loginStartup(app, true, { ...portable, env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Tools' } }) === null && writes.length === 0, '找不到外层启动器时不登记临时解压路径')

  ok(loginStartup(app, true, runtime) === true, '开启后重新读取系统状态')
  assert.deepEqual(writes.at(-1), { name, path: runtime.execPath, openAtLogin: true })
  ok(loginStartup(app, true, runtime) === true && writes.length === 1, '重复开启不写系统设置')
  item.enabled = false
  ok(loginStartup(app, undefined, runtime) === false, 'Windows 里停用后读为关闭')
  ok(loginStartup(app, true, runtime) === true && writes.length === 2, '可以从砚内重新开启被 Windows 停用的项目')

  ok(loginStartup(app, true, portable) === true && writes.at(-1).path === portable.env.PORTABLE_EXECUTABLE_FILE, '便携版登记外层启动器')
  ok(loginStartup(app, false, runtime) === false && writes.length === 3, '关闭另一份砚不移除便携版启动项')
  assert.throws(() => loginStartup({ ...app, setLoginItemSettings() {} }, false, portable), /Windows/)
  ok(loginStartup(app, undefined, portable) === true, '系统拒绝更改时不报成功')
  ok(loginStartup(app, false, portable) === false && !item && writes.at(-1).openAtLogin === false, '关闭时移除当前用户的启动项')
})

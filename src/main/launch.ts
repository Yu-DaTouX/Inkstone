import { app } from 'electron'
import type { YanBuildInfo } from '../shared/build-info'
import { compileCacheHome, settleCompileCache, startCompileCache } from './compile-cache'

declare const __YAN_BUILD__: YanBuildInfo

const home = compileCacheHome(process.env, process.argv, () => app.getPath('userData'))
const on = !!home && startCompileCache(home, `${__YAN_BUILD__.version}-${__YAN_BUILD__.buildTime}`)

// 顶层等待让 Electron 等主程序执行完才发 ready，和直接拿它当入口时一样
await import('./index.js')

// 等启动那阵忙过去再写盘
if (on) void app.whenReady().then(() => setTimeout(() => void settleCompileCache(), 10_000).unref())

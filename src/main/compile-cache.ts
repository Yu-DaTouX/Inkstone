import { flushCompileCache, enableCompileCache, constants } from 'node:module'
import { readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/** V8 编译结果按构建分目录存放：每次启动都要重新编译几 MB 的主进程代码，存下来第二次起直接读。 */
const ROOT_NAME = 'main-compile-cache'

let current: string | null = null

export function compileCacheDir(userData: string, build: string): string {
  return join(userData, ROOT_NAME, build.replace(/[^\w.-]+/g, '-') || 'dev')
}

/**
 * 和主程序用同一个用户数据目录；规则与 paths.ts 的 ELECTRON_USER_DATA_DIR 一致。
 * 便携版不存：它每次解压到临时目录运行，也不该在 U 盘以外留东西。
 */
export function compileCacheHome(env: NodeJS.ProcessEnv, argv: readonly string[], fallback: () => string): string | null {
  const given = env.YAN_USER_DATA?.trim() || argv.find((arg) => arg.startsWith('--yan-user-data='))?.slice('--yan-user-data='.length).trim()
  if (given) return given
  return env.PORTABLE_EXECUTABLE_DIR?.trim() || env.PORTABLE_EXECUTABLE_FILE?.trim() ? null : fallback()
}

/** 必须在主入口模块加载前调用；目录写不了时 Node 自己退回不用缓存。 */
export function startCompileCache(userData: string, build: string, enable: typeof enableCompileCache = enableCompileCache): boolean {
  try {
    const dir = compileCacheDir(userData, build)
    const { status } = enable(dir)
    if (status !== constants.compileCacheStatus.ENABLED) return false
    current = dir
    return true
  } catch {
    return false
  }
}

/**
 * 启动忙完后落盘，再删掉旧版本留下的目录。
 * 不等退出时才写：app.exit 和系统关机都可能跳过那一步，而且这时写能把启动中才编译的函数一起存进去。
 */
export async function settleCompileCache(flush: () => void = flushCompileCache): Promise<void> {
  const dir = current
  if (!dir) return
  current = null
  flush()
  const root = dirname(dir)
  const names = await readdir(root).catch(() => [] as string[])
  await Promise.all(names.filter((name) => name !== basename(dir)).map((name) => rm(join(root, name), { recursive: true, force: true }).catch(() => undefined)))
}

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { ANDROID_SYSTEM_IMAGE_API, type AndroidSdkStatus } from '../../shared/android-sdk'
import { YAN_DIR } from '../paths'

export const WIN = process.platform === 'win32'
export const MANAGED_SDK = join(YAN_DIR, 'android-sdk')
export const MANAGED_JDK = join(YAN_DIR, 'android-jdk')

export const exe = (name: string): string => (WIN ? `${name}.exe` : name)
export const abi = (): string => (process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64')

function studioSdk(): string {
  if (WIN) return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Android', 'Sdk')
  return process.platform === 'darwin' ? join(homedir(), 'Library', 'Android', 'sdk') : join(homedir(), 'Android', 'Sdk')
}

export function resolveSdkRoot(): { root: string; source: AndroidSdkStatus['sdkSource'] } {
  for (const value of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]) {
    if (value && existsSync(value)) return { root: value, source: 'env' }
  }
  const studio = studioSdk()
  if (existsSync(studio)) return { root: studio, source: 'studio' }
  return { root: MANAGED_SDK, source: 'managed' }
}

export function adbPath(root = resolveSdkRoot().root): string | null {
  const path = join(root, 'platform-tools', exe('adb'))
  return existsSync(path) ? path : null
}

export function emulatorPath(root = resolveSdkRoot().root): string | null {
  const path = join(root, 'emulator', exe('emulator'))
  return existsSync(path) ? path : null
}

export function systemImageDir(root: string): string {
  return join(root, 'system-images', `android-${ANDROID_SYSTEM_IMAGE_API}`, 'google_apis', abi())
}

export function installedSystemImage(root: string): string | null {
  if (existsSync(join(systemImageDir(root), 'system.img'))) return systemImageDir(root)
  const base = join(root, 'system-images')
  const list = (dir: string): string[] => {
    try { return readdirSync(dir).map((name) => join(dir, name)) } catch { return [] }
  }
  for (const api of list(base).reverse()) {
    for (const tag of list(api)) {
      const image = list(tag).find((dir) => existsSync(join(dir, 'system.img')))
      if (image) return image
    }
  }
  return null
}

// 解压用 tar。Windows 上 PATH 里常先排着 Git 自带的 GNU tar：它把 C:\ 当成远程主机（"Cannot connect to C: resolve failed"），
// 而且不认 zip；系统自带的 System32\tar.exe（bsdtar）两样都行，所以优先用它
export function tarCommand(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string {
  if (platform !== 'win32') return 'tar'
  const system = join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32', 'tar.exe')
  return exists(system) ? system : 'tar'
}

export function emulatorLogPath(): string {
  return join(YAN_DIR, 'android-emulator.log')
}

export function avdHome(): string {
  if (process.env.ANDROID_AVD_HOME) return process.env.ANDROID_AVD_HOME
  return join(process.env.ANDROID_SDK_HOME ?? process.env.ANDROID_USER_HOME ?? homedir(), '.android', 'avd')
}

export function listAvds(): string[] {
  try {
    return readdirSync(avdHome()).filter((name) => name.endsWith('.ini')).map((name) => name.slice(0, -4)).sort()
  } catch {
    return []
  }
}

// AVD 配置指向的系统镜像目录里没有 system.img（镜像没装、被删了，或装的是别的版本）时返回那个目录，否则返回 null。
// 读不出配置就不下结论：交给 emulator 自己报错
export function avdMissingImage(avd: string, root = resolveSdkRoot().root, home = avdHome()): string | null {
  try {
    const ini = readFileSync(join(home, `${avd}.ini`), 'utf8')
    const avdDir = ini.match(/^path\s*=\s*(.+)$/m)?.[1]?.trim() ?? join(home, `${avd}.avd`)
    const config = readFileSync(join(avdDir, 'config.ini'), 'utf8')
    const sysdir = config.match(/^image\.sysdir\.1\s*=\s*(.+)$/m)?.[1]?.trim()
    if (!sysdir) return null
    const dir = resolve(root, sysdir)
    return existsSync(join(dir, 'system.img')) ? null : dir
  } catch {
    return null
  }
}

function javaHomeCandidates(): string[] {
  const managed = (() => {
    try { return readdirSync(MANAGED_JDK).map((name) => join(MANAGED_JDK, name)) } catch { return [] }
  })()
  const studio = WIN
    ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Android', 'Android Studio', 'jbr')]
    : process.platform === 'darwin'
      ? ['/Applications/Android Studio.app/Contents/jbr/Contents/Home']
      : ['/opt/android-studio/jbr', join(homedir(), 'android-studio', 'jbr')]
  return [...(process.env.JAVA_HOME ? [process.env.JAVA_HOME] : []), ...managed, ...studio]
}

export function resolveJavaHome(): string | null {
  return javaHomeCandidates().find((home) => existsSync(join(home, 'bin', exe('java')))) ?? null
}

export function javaOnPath(): boolean {
  try { return spawnSync('java', ['-version'], { windowsHide: true, timeout: 5000 }).status === 0 } catch { return false }
}

export function emulatorEnv(): Record<string, string> {
  const env = androidAgentEnv()
  if (!env.PATH) return env
  const own = join(env.ANDROID_HOME, 'platform-tools')
  const path = env.PATH.split(delimiter).filter((dir) => dir === own || !existsSync(join(dir, exe('adb'))))
  return { ...env, PATH: path.join(delimiter) }
}

export function androidAgentEnv(): Record<string, string> {
  const { root } = resolveSdkRoot()
  if (!adbPath(root)) return {}
  const dirs = [join(root, 'platform-tools'), ...(emulatorPath(root) ? [join(root, 'emulator')] : [])]
  const javaHome = resolveJavaHome()
  if (javaHome) dirs.push(join(javaHome, 'bin'))
  return {
    ANDROID_HOME: root,
    ANDROID_SDK_ROOT: root,
    ...(javaHome && !process.env.JAVA_HOME ? { JAVA_HOME: javaHome } : {}),
    PATH: `${dirs.join(delimiter)}${delimiter}${process.env.PATH ?? ''}`
  }
}

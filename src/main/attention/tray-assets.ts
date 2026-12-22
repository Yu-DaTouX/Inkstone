export type TrayTheme = 'on-light' | 'on-dark'
export type TrayAnimationState = 'idle' | 'running' | 'waiting'

export interface TrayFrame {
  image: unknown
  durationMs: number
}

export interface TrayFrameSet {
  frames: readonly TrayFrame[]
  static?: unknown
}

export interface TrayAssetDeps {
  dirs: readonly string[]
  createImage(path: string): unknown
  readFile(path: string): string
  exists(path: string): boolean
  onWarn?(message: string): void
}

export interface TrayAssetStore {
  load(): boolean
  set(state: TrayAnimationState, theme: TrayTheme): TrayFrameSet | undefined
  ready(): boolean
  sourceHash(): string | undefined
  dispose(): void
}

interface Manifest {
  version: number
  sourceHash?: string
  timelines: Record<string, { frames: { durationMs: number }[] }>
  themes: Record<string, { static: Record<string, string>; running: string[]; waiting: string[] }>
}

const STATE_KEYS: readonly TrayAnimationState[] = ['idle', 'running', 'waiting']
const THEMES: readonly TrayTheme[] = ['on-light', 'on-dark']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function validateManifest(raw: unknown): Manifest {
  if (!isRecord(raw) || raw.version !== 1) throw new Error('manifest.version 必须是 1')
  if (!isRecord(raw.timelines) || !isRecord(raw.themes)) throw new Error('manifest 缺少 timelines / themes')
  const timelines = raw.timelines as Manifest['timelines']
  const themes = raw.themes as Manifest['themes']
  for (const state of ['running', 'waiting']) {
    const line = timelines[state]
    if (!isRecord(line) || !Array.isArray(line.frames) || line.frames.length === 0) throw new Error(`manifest.timelines.${state} 缺失`)
    for (const frame of line.frames) {
      if (!isRecord(frame) || typeof frame.durationMs !== 'number' || frame.durationMs <= 0) throw new Error(`manifest.timelines.${state} 帧时长无效`)
    }
  }
  for (const theme of THEMES) {
    const entry = themes[theme]
    if (!isRecord(entry) || !isRecord(entry.static)) throw new Error(`manifest.themes.${theme} 缺失`)
    for (const key of STATE_KEYS) {
      const file = entry.static[key]
      if (typeof file !== 'string' || !file) throw new Error(`manifest.themes.${theme}.static.${key} 缺失`)
    }
    for (const state of ['running', 'waiting'] as const) {
      const files = entry[state]
      if (!Array.isArray(files) || files.some((file) => typeof file !== 'string' || !file)) throw new Error(`manifest.themes.${theme}.${state} 帧列表无效`)
      if (files.length !== timelines[state].frames.length) throw new Error(`manifest.themes.${theme}.${state} 帧数与时间线不符`)
    }
  }
  return raw as unknown as Manifest
}

export function createTrayAssetStore(deps: TrayAssetDeps): TrayAssetStore {
  let manifest: Manifest | null = null
  let dir: string | null = null
  const cache = new Map<string, TrayFrameSet>()
  const statics = new Map<string, unknown>()

  const warn = (message: string): void => {
    try {
      deps.onWarn?.(message)
    } catch {
    }
  }

  const image = (file: string): unknown => {
    if (!dir) return undefined
    try {
      return deps.createImage(`${dir}/${file}`)
    } catch (error) {
      warn(`托盘素材读取失败 ${file}：${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  const staticFor = (theme: TrayTheme, state: TrayAnimationState): unknown => {
    const key = `${theme}:${state}`
    if (statics.has(key)) return statics.get(key)
    const file = manifest?.themes[theme]?.static?.[state]
    const value = file ? image(file) : undefined
    statics.set(key, value)
    return value
  }

  const failedSets = new Set<string>()

  const buildSet = (state: TrayAnimationState, theme: TrayTheme): TrayFrameSet | undefined => {
    if (!manifest || !dir) return undefined
    const key = `${theme}:${state}`
    if (cache.has(key)) return cache.get(key)
    if (failedSets.has(key)) return undefined
    if (state === 'idle') {
      const idle = staticFor(theme, 'idle')
      if (idle === undefined) {
        failedSets.add(key)
        return undefined
      }
      const entry: TrayFrameSet = { frames: [{ image: idle, durationMs: 1 }], static: idle }
      cache.set(key, entry)
      return entry
    }
    const durations = manifest.timelines[state].frames
    const files = manifest.themes[theme][state]
    const frames: TrayFrame[] = []
    let ok = files.length === durations.length
    for (let i = 0; ok && i < files.length; i += 1) {
      const img = image(files[i])
      if (img === undefined) {
        ok = false
        break
      }
      frames.push({ image: img, durationMs: durations[i].durationMs })
    }
    if (!ok) {
      failedSets.add(key)
      warn(`托盘 ${theme}/${state} 帧不全，退回静态`)
      return undefined
    }
    const entry: TrayFrameSet = { frames, static: staticFor(theme, state) }
    cache.set(key, entry)
    return entry
  }

  return {
    load() {
      cache.clear()
      statics.clear()
      failedSets.clear()
      manifest = null
      dir = null
      const found = deps.dirs.find((candidate) => deps.exists(`${candidate}/manifest.json`))
      if (!found) {
        warn('未找到 build/tray/manifest.json：托盘保持静态精修标志')
        return false
      }
      try {
        manifest = validateManifest(JSON.parse(deps.readFile(`${found}/manifest.json`)))
      } catch (error) {
        manifest = null
        warn(`托盘 manifest 无效：${error instanceof Error ? error.message : String(error)}`)
        return false
      }
      dir = found
      return true
    },
    set(state, theme) {
      return buildSet(state, theme)
    },
    ready: () => manifest !== null && dir !== null,
    sourceHash: () => manifest?.sourceHash,
    dispose() {
      cache.clear()
      statics.clear()
      failedSets.clear()
      manifest = null
      dir = null
    }
  }
}

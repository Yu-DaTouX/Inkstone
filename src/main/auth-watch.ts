import { readFile } from 'node:fs/promises'
import { watchModelsFile, type ModelsWatchOptions } from './models-watch'

export interface AuthChange {
  // 已配置的 provider 有增减；pi 的模型表是启动时的快照，只有这种情况需要重启
  providersChanged: boolean
}

export interface AuthWatcher {
  close(): void
  // 砚自己写完 auth.json 后调用：更新基线，返回这次写入是否增减了 provider
  noteWritten(text: string): AuthChange
}

export type AuthWatchOptions = Omit<ModelsWatchOptions, 'onChange' | 'track'> & {
  onChange: (change: AuthChange) => void
}

export function authProviderSet(text: string | null): string {
  if (!text) return ''
  try {
    const data = JSON.parse(text) as unknown
    if (!data || typeof data !== 'object' || Array.isArray(data)) return ''
    return Object.keys(data).sort().join('\n')
  } catch {
    return ''
  }
}

async function readIfExists(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export function watchAuthFile(opts: AuthWatchOptions): AuthWatcher {
  const { onChange, read = readIfExists, ...rest } = opts
  let providers: string | null = null
  const advance = (text: string | null): AuthChange => {
    const next = authProviderSet(text)
    const providersChanged = providers !== null && next !== providers
    providers = next
    return { providersChanged }
  }
  const inner = watchModelsFile({
    ...rest,
    track: false,
    read: async (file) => {
      const text = await read(file)
      // 第一次读到的是启动时的基线
      if (providers === null) providers = authProviderSet(text)
      return text
    },
    onChange: (text) => onChange(advance(text))
  })
  return {
    close: () => inner.close(),
    noteWritten(text) {
      inner.noteWritten(text)
      return advance(text)
    }
  }
}

import type { PluggableList } from 'unified'

type HtmlLoadState = 'idle' | 'pending' | 'ready' | 'failed'

const RETRY_AFTER_MS = 15_000

type Listener = () => void

let state: HtmlLoadState = 'idle'
let plugins: PluggableList | null = null
let failedAt = 0
const listeners = new Set<Listener>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function htmlLoadState(): HtmlLoadState {
  return state
}

export function htmlPlugins(): PluggableList | null {
  return plugins
}

export function subscribeHtml(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function requestHtml(now = Date.now()): void {
  if (state === 'pending' || state === 'ready') return
  if (state === 'failed' && now - failedAt < RETRY_AFTER_MS) return
  state = 'pending'
  emit()
  void Promise.all([import('rehype-raw'), import('rehype-sanitize')]).then(
    ([rehypeRaw, rehypeSanitize]) => {
      const schema = {
        ...rehypeSanitize.defaultSchema,
        tagNames: (rehypeSanitize.defaultSchema.tagNames ?? []).filter((tag) => tag !== 'source')
      }
      plugins = [rehypeRaw.default, [rehypeSanitize.default, schema]]
      state = 'ready'
      emit()
    },
    () => {
      state = 'failed'
      failedAt = Date.now()
      emit()
    }
  )
}

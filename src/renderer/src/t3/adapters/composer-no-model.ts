import { useEffect } from 'react'
import { useStore } from '../../state/store'
import { useAntigravityDiscovery } from '../../state/antigravity-discovery'

// pi 一个可用模型都没有时，会话模型是 provider 为 'unknown' 的占位；Antigravity 不经 pi，要单独看探测结果
export function hasNoUsableModel(input: {
  hasSession: boolean
  provider: string | undefined
  modelCount: number
  antigravityModelCount: number
}): boolean {
  if (!input.hasSession || input.modelCount > 0 || input.antigravityModelCount > 0) return false
  return !input.provider || input.provider === 'unknown'
}

export function useNoUsableModel(): boolean {
  const cwd = useStore((s) => s.session?.cwd ?? s.settings?.cwd)
  const { discovery, discover } = useAntigravityDiscovery(cwd)
  const hasSession = useStore((s) => !!s.session)
  const provider = useStore((s) => s.session?.model?.provider)
  const modelCount = useStore((s) => s.models.length)
  const none = hasNoUsableModel({ hasSession, provider, modelCount, antigravityModelCount: discovery?.models?.length ?? 0 })
  useEffect(() => {
    if (none) discover()
  }, [none, discover])
  return none
}

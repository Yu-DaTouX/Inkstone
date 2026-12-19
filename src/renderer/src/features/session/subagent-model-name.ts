import { ANTIGRAVITY_PROVIDER, type AntigravityModel } from '../../../../shared/antigravity'
import { useAntigravityDiscovery } from '../../state/antigravity-discovery'
import { useStore } from '../../state/store'
import { modelDisplayName, type ModelNameEntry } from '../../patterns/model-display-name'

const ANTIGRAVITY_PREFIX = `${ANTIGRAVITY_PROVIDER}/`

// Antigravity 模型不在 pi 的模型表里，名字来自 CLI 探测；探测还没回来时按 id 排成可读名，别露出小写 id。
export function subagentModelName(identity: string, catalog: readonly ModelNameEntry[], antigravity?: readonly AntigravityModel[]): string {
  if (identity.startsWith(ANTIGRAVITY_PREFIX)) {
    const id = identity.slice(ANTIGRAVITY_PREFIX.length)
    const hit = antigravity?.find((model) => model.id === id && model.name)
    if (hit) return hit.name
  }
  return modelDisplayName(identity, catalog)
}

export function useSubagentModelName(identity: string | undefined): string | null {
  const models = useStore((s) => s.models)
  const cwd = useStore((s) => s.session?.cwd ?? s.settings?.cwd)
  const { discovery } = useAntigravityDiscovery(identity?.startsWith(ANTIGRAVITY_PREFIX) ? cwd : undefined)
  return identity ? subagentModelName(identity, models, discovery?.models) : null
}

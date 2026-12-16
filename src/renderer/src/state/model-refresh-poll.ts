import type { Store } from './store'

let timer: ReturnType<typeof setTimeout> | null = null
let generation = 0

// 运行实例重启后模型表要过一会儿才换新；每 2 秒重读一次，直到列表变了或约 40 秒后放弃。
// 同一时间只保留一轮，后来的调用接替前一轮。
export function pollModelsUntilChanged(get: () => Store): void {
  const mine = ++generation
  if (timer) clearTimeout(timer)
  const signature = (models: Store['models']): string => models.map((model) => `${model.provider}:${model.id}`).sort().join('|')
  const before = signature(get().models)
  let tries = 0
  const tick = async (): Promise<void> => {
    timer = null
    if (mine !== generation) return
    if (get().conn === 'ready') {
      await get().reloadModels()
      if (mine !== generation) return
      if (signature(get().models) !== before) return
    }
    if (mine === generation && ++tries < 20) timer = setTimeout(() => void tick(), 2000)
  }
  timer = setTimeout(() => void tick(), 1500)
}

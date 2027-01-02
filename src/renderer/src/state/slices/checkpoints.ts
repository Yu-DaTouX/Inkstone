import type { Store } from '../store'
import type { SliceContext } from './shared'

export type CheckpointsSlice = Pick<Store, 'checkpoints' | 'rewind' | 'refreshCheckpoints' | 'openRewind' | 'closeRewind'>

// 换着看会话时，晚回来的上一个会话的列表不能盖掉现在这个的
let listedFor = ''

export function createCheckpointsSlice({ set, get }: SliceContext): CheckpointsSlice {
  return {
  checkpoints: [],
  rewind: null,
  refreshCheckpoints: async (view) => {
    listedFor = view.sessionId
    try {
      const list = await window.yan.checkpoints.list(view)
      if (listedFor !== view.sessionId) return
      const prev = get().checkpoints
      if (prev.length === list.length && prev.every((r, i) => r.id === list[i].id)) return
      set({ checkpoints: list })
    } catch {
    }
  },
  openRewind: (target) => set({ rewind: target }),
  closeRewind: () => set({ rewind: null }),
  }
}

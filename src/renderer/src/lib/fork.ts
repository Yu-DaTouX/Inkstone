import type { UIMessageImage } from '../../../shared/ipc'
import { useStore } from '../state/store'

export async function forkAt(entryId: string, images?: readonly UIMessageImage[]): Promise<boolean> {
  return useStore.getState().fork(entryId, images)
}

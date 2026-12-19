import { create } from 'zustand'

interface CloseAskState {
  open: boolean
  show(): void
  hide(): void
}

export const useCloseAsk = create<CloseAskState>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false })
}))

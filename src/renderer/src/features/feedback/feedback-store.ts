import { create } from 'zustand'

interface FeedbackState {
  open: boolean
  show(): void
  hide(): void
}

export const useFeedback = create<FeedbackState>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false })
}))

export const openFeedback = (): void => useFeedback.getState().show()

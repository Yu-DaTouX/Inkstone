import { create } from 'zustand'

interface PrivacyCaptureState {
  open: boolean
  show: () => void
  hide: () => void
}

export const usePrivacyCapture = create<PrivacyCaptureState>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false })
}))

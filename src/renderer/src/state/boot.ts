import { applyAppearanceV3 } from '../lib/appearance-v3'
import { useStore } from './store'

let started = false

export function startBoot(): void {
  if (started) return
  started = true
  window.yan.onPush((m) => useStore.getState().applyPush(m))
  void window.yan.getSettings().then((settings) => {
    if (!useStore.getState().settings) applyAppearanceV3(document.documentElement, settings)
  }).catch(() => undefined)
  void useStore.getState().bootstrap()
}

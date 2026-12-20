import { applyAppearanceV3 } from '../lib/appearance-v3'
import { useStore } from './store'
import { subscribePush } from './push-subscription'
import { openRemoteComputer } from '../features/settings/general/ControlComputers'

let started = false

export function startBoot(): void {
  if (started) return
  started = true
  subscribePush('*', (m) => {
    if (m.ch === 'terminal' && m.payload.kind !== 'agent' && m.payload.kind !== 'removed') return
    if (m.ch === 'runs' || m.ch === 'watch' || m.ch === 'session-share' || m.ch === 'backup-progress' ||
        m.ch === 'github-clone' || m.ch === 'browser-site-ask') return
    if (m.ch === 'remote-preferences') {
      useStore.setState(({ settings }) => settings ? { settings: { ...settings, ...m.payload } } : {})
      return
    }
    if (m.ch === 'remote-computers') {
      // 点了另一台电脑的通知：在右栏打开它
      const id = m.payload.open
      if (id) void window.yan.remote.computers().then((list) => {
        const computer = list.find((item) => item.id === id)
        if (computer) openRemoteComputer(computer)
      }).catch(() => undefined)
      return
    }
    useStore.getState().applyPush(m)
  })
  const initialSettings = window.yan.getSettings()
  void initialSettings.then((settings) => {
    if (!useStore.getState().settings) applyAppearanceV3(document.documentElement, settings)
  }).catch(() => undefined)
  void useStore.getState().bootstrap(initialSettings)
}

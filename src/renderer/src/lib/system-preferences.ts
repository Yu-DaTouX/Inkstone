import { useEffect } from 'react'
import { useStore } from '../state/store'
import { setTimeFormatPreference } from './time-format'

export function useSystemPreferenceSync(): void {
  const follow = useStore((s) => s.settings?.themeFollowSystem === true)
  const timeFormat = useStore((s) => s.settings?.timeFormat)

  useEffect(() => setTimeFormatPreference(timeFormat), [timeFormat])

  useEffect(() => {
    if (!follow) return undefined
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = (): void => {
      const want = mq.matches ? 'dark' : 'light'
      const state = useStore.getState()
      if (state.settings?.themeFollowSystem && state.settings.theme !== want) void state.patchSettings({ theme: want }).catch(() => undefined)
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [follow])
}

import { useEffect } from 'react'
import { create } from 'zustand'
import type { LiveUsdRates } from '../../../../shared/currency'

interface LiveRatesState {
  live: LiveUsdRates | null
  at: number
  loading: boolean
}

const RELOAD_MS = 60 * 60_000

export const useLiveRatesStore = create<LiveRatesState>(() => ({ live: null, at: 0, loading: false }))

function ensureLiveRates(): void {
  const state = useLiveRatesStore.getState()
  if (state.loading || (state.at && Date.now() - state.at < RELOAD_MS)) return
  if (typeof window.yan?.usageRates !== 'function') return
  useLiveRatesStore.setState({ loading: true })
  void window.yan.usageRates().then(
    (live) => useLiveRatesStore.setState((s) => ({ live: live ?? s.live, at: Date.now(), loading: false })),
    () => useLiveRatesStore.setState({ at: Date.now(), loading: false })
  )
}

/** 只有当前货币要换算时才去取汇率；美元用户不联网 */
export function useLiveRates(needed: boolean): LiveUsdRates | null {
  const live = useLiveRatesStore((s) => s.live)
  useEffect(() => {
    if (needed) ensureLiveRates()
  }, [needed])
  return needed ? live : null
}

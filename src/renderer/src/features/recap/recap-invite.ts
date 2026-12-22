import { useCallback, useEffect, useState } from 'react'
import type { YearRecap } from '../../../../shared/year-recap'
import { hasVisibleBlocker } from '../feedback/coach-blocker'
import { recapYear } from './recap-format'

const STORE_KEY = 'yan.recap.invite'
const MIN_ACTIVE_DAYS = 7
const QUIET_MS = 2500
const POLL_MS = 500

export interface InviteRecord {
  version: string
  year?: number
}

// 每次更新后最多送一次、每个年份只送一次，只在十二月和一月送
export function inviteYear(now: Date, version: string, saved: InviteRecord | null): number | null {
  const month = now.getMonth()
  const year = recapYear(now)
  if ((month !== 11 && month !== 0) || saved?.version === version || saved?.year === year) return null
  return year
}

function readRecord(): InviteRecord | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as InviteRecord | null
    return typeof saved?.version === 'string' ? saved : null
  } catch {
    return null
  }
}

function writeRecord(record: InviteRecord): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(record))
  } catch {
    // 存不下时下次启动会再送一次
  }
}

// 不抢正在打字的手，也不叠在别的对话框上
function whenQuiet(done: () => void): () => void {
  let since = performance.now()
  const touch = (): void => { since = performance.now() }
  const stop = (): void => {
    window.clearInterval(timer)
    window.removeEventListener('keydown', touch, true)
    window.removeEventListener('pointerdown', touch, true)
  }
  const timer = window.setInterval(() => {
    if (document.hidden || hasVisibleBlocker(document)) touch()
    else if (performance.now() - since >= QUIET_MS) {
      stop()
      done()
    }
  }, POLL_MS)
  window.addEventListener('keydown', touch, true)
  window.addEventListener('pointerdown', touch, true)
  return stop
}

export function useRecapInvite(): { recap: YearRecap | null; seen: () => void; close: () => void } {
  const [invite, setInvite] = useState<{ recap: YearRecap; version: string } | null>(null)
  useEffect(() => {
    let live = true
    let stop = (): void => undefined
    const prepare = async (): Promise<void> => {
      const { current: version } = await window.yan.appUpdate.status()
      const saved = readRecord()
      const year = inviteYear(new Date(), version, saved)
      const recap = year === null ? null : await window.yan.yearRecap(year)
      if (!live) return
      if (!recap || recap.activeDays < MIN_ACTIVE_DAYS) {
        writeRecord({ ...saved, version })
        return
      }
      stop = whenQuiet(() => setInvite({ recap, version }))
    }
    void prepare().catch(() => undefined)
    return () => {
      live = false
      stop()
    }
  }, [])
  const seen = useCallback(() => {
    if (invite) writeRecord({ version: invite.version, year: invite.recap.year })
  }, [invite])
  const close = useCallback(() => setInvite(null), [])
  return { recap: invite?.recap ?? null, seen, close }
}

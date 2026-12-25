import { useEffect, useRef, useState } from 'react'
import type { SessionSearchHit } from '../../../../shared/ipc'
import type { PaletteMode } from './command-items'
import {
  GLOBAL_MESSAGE_LIMIT_DEFAULT,
  GLOBAL_MESSAGE_LIMIT_MODE,
  GLOBAL_MESSAGE_QUERY_DELAY,
  shouldSearchGlobalSessions
} from './command-message-search'

export interface PaletteSessionSearch {
  phase: 'idle' | 'searching' | 'done'
  hits: SessionSearchHit[]
  query: string
  failed: boolean
  indexed: number
  total: number
}

const IDLE: PaletteSessionSearch = {
  phase: 'idle',
  hits: [],
  query: '',
  failed: false,
  indexed: 0,
  total: 0
}

export function usePaletteSessionSearch(isOpen: boolean, mode: PaletteMode, term: string): PaletteSessionSearch {
  const [state, setState] = useState<PaletteSessionSearch>(IDLE)
  const sequence = useRef(0)
  const trimmed = term.trim()
  const searchable = isOpen && shouldSearchGlobalSessions(mode, trimmed)
  const limit = mode === 'message' ? GLOBAL_MESSAGE_LIMIT_MODE * 2 : GLOBAL_MESSAGE_LIMIT_DEFAULT * 2

  useEffect(() => {
    sequence.current += 1
    const current = sequence.current
    if (!searchable) {
      setState(IDLE)
      return undefined
    }
    setState((prev) => ({
      ...prev,
      phase: 'searching',
      query: trimmed,
      failed: false,
      hits: prev.query === trimmed ? prev.hits : []
    }))
    const timer = window.setTimeout(() => {
      window.yan
        .searchSessions(trimmed, limit)
        .then((result) => {
          if (sequence.current !== current) return
          setState({
            phase: 'done',
            hits: result.hits,
            query: trimmed,
            failed: false,
            indexed: result.indexed,
            total: result.total
          })
        })
        .catch(() => {
          if (sequence.current !== current) return
          setState({
            phase: 'done',
            hits: [],
            query: trimmed,
            failed: true,
            indexed: 0,
            total: 0
          })
        })
    }, GLOBAL_MESSAGE_QUERY_DELAY)
    return () => window.clearTimeout(timer)
  }, [searchable, trimmed, limit])

  return state
}

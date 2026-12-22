import { createContext } from 'react'
import { create } from 'zustand'
import type { TranslateResult, TranslateService } from '../../../../shared/translate'

interface SessionTranslateState {
  sessions: Readonly<Record<string, true>>
  pending: number
  toggle: (sessionId: string) => void
}

export const useSessionTranslate = create<SessionTranslateState>((set) => ({
  sessions: {},
  pending: 0,
  toggle: (sessionId) => set((state) => {
    const { [sessionId]: on, ...rest } = state.sessions
    return { sessions: on ? rest : { ...rest, [sessionId]: true } }
  })
}))

export const AutoTranslateScope = createContext(false)

interface Job {
  text: string
  limit: number
  wanted: () => boolean
  resolve: (result: TranslateResult | null) => void
  reject: (reason: unknown) => void
}

const queue: Job[] = []
let active = 0

function pump(): void {
  while (queue.length && active < queue[0].limit) {
    const job = queue.shift()!
    // Rows scrolled away or switched back to the original no longer need a request.
    if (!job.wanted()) {
      job.resolve(null)
      continue
    }
    active += 1
    window.yan.translateText(job.text).then(job.resolve, job.reject).finally(() => {
      active -= 1
      pump()
    })
  }
  useSessionTranslate.setState({ pending: active + queue.length })
}

export function queueTranslation(text: string, service: TranslateService, wanted: () => boolean): Promise<TranslateResult | null> {
  return new Promise((resolve, reject) => {
    // The model service starts one process per message.
    queue.push({ text, limit: service === 'model' ? 1 : 3, wanted, resolve, reject })
    pump()
  })
}

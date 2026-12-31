import { readFileSync } from 'node:fs'
import { atomicWriteFileSync } from './atomic-write'
import { backupCorruptFileSync } from './persisted-document'
import type { SessionMessageKind, SessionReplyStatus } from '../shared/session-message'

export interface MailParty {
  sessionId: string
  title: string
}

export interface Letter {
  id: string
  kind: SessionMessageKind
  from: MailParty
  to: MailParty
  text: string
  hop: number
  re?: string
  status?: SessionReplyStatus
  createdAt: number
  state: 'queued' | 'sending' | 'delivered'
  attempts?: number
  /** 发送方已经被告知「没能确认」，之后仍找不到就不再重复告知 */
  told?: boolean
  /** 发送方已经被告知「对方正在等待用户确认或提问」，避免重复通知 */
  waitingNotified?: boolean
}

export interface SenderWords {
  id: string
  to: string
  title: string
  words: string[]
  at: number
}

export interface MailboxState {
  letters: Letter[]
  /** 用户亲手停掉、还没再发言的会话 */
  stopped: string[]
  words: SenderWords[]
}

export interface MailboxStore {
  load(): MailboxState
  save(state: MailboxState): void
}

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const MAX_STOPPED = 200
const MAX_WORDS = 200

function isParty(value: unknown): value is MailParty {
  const party = value as MailParty | null
  return !!party && typeof party.sessionId === 'string' && typeof party.title === 'string'
}

function isLetter(value: unknown): value is Letter {
  const letter = value as Letter | null
  return !!letter && typeof letter.id === 'string' && (letter.kind === 'message' || letter.kind === 'reply') &&
    isParty(letter.from) && isParty(letter.to) && typeof letter.text === 'string' &&
    typeof letter.hop === 'number' && typeof letter.createdAt === 'number' &&
    (letter.state === 'queued' || letter.state === 'sending' || letter.state === 'delivered')
}

function isWords(value: unknown): value is SenderWords {
  const words = value as SenderWords | null
  return !!words && typeof words.id === 'string' && typeof words.to === 'string' && typeof words.title === 'string' &&
    typeof words.at === 'number' && Array.isArray(words.words) && words.words.every((item) => typeof item === 'string')
}

export function pruneMailbox(state: MailboxState, now: number): MailboxState {
  const fresh = (at: number): boolean => now - at < MAX_AGE_MS
  return {
    letters: state.letters.filter((letter) => fresh(letter.createdAt)),
    stopped: state.stopped.slice(-MAX_STOPPED),
    words: state.words.filter((words) => fresh(words.at)).slice(-MAX_WORDS)
  }
}

export function createMailboxStore(file: string, now: () => number = Date.now): MailboxStore {
  return {
    load() {
      let text: string
      try {
        text = readFileSync(file, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { letters: [], stopped: [], words: [] }
        throw error
      }
      let parsed: { version?: unknown; state?: Partial<Record<keyof MailboxState, unknown>> } | undefined
      try {
        parsed = JSON.parse(text)
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
      const raw = parsed?.version === 1 ? parsed.state : undefined
      const letters = Array.isArray(raw?.letters) ? raw.letters.filter(isLetter) : []
      const stopped = Array.isArray(raw?.stopped) ? raw.stopped.filter((id): id is string => typeof id === 'string') : []
      const words = Array.isArray(raw?.words) ? raw.words.filter(isWords) : []
      const state = pruneMailbox({ letters, stopped, words }, now())
      if (!Array.isArray(raw?.letters) || !Array.isArray(raw.stopped) || !Array.isArray(raw.words) ||
          letters.length !== raw.letters.length || stopped.length !== raw.stopped.length || words.length !== raw.words.length) {
        backupCorruptFileSync(file)
        atomicWriteFileSync(file, JSON.stringify({ version: 1, state }), { durable: true })
      }
      return state
    },
    save(state) {
      try {
        atomicWriteFileSync(file, JSON.stringify({ version: 1, state: pruneMailbox(state, now()) }), { durable: true })
      } catch (error) {
        console.warn('[session-mailbox] 会话消息没能写盘', error)
      }
    }
  }
}

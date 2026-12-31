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
  load(strict?: boolean): MailboxState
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
  let needsBackup = false
  return {
    load(strict = false) {
      needsBackup = false
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; state?: Partial<Record<keyof MailboxState, unknown>> }
        const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
        if (parsed?.version !== 1 || !parsed.state || typeof parsed.state !== 'object' || Array.isArray(parsed.state)) {
          if (strict) throw new TypeError(file)
          needsBackup = true
          return { letters: [], stopped: [], words: [] }
        }
        needsBackup = !Array.isArray(parsed.state.letters) || !Array.isArray(parsed.state.stopped) || !Array.isArray(parsed.state.words)
        if (strict && (needsBackup || !list(parsed.state.letters).every(isLetter) || !list(parsed.state.stopped).every((id) => typeof id === 'string') || !list(parsed.state.words).every(isWords))) throw new TypeError(file)
        return pruneMailbox({
          letters: list(parsed.state?.letters).filter(isLetter),
          stopped: list(parsed.state?.stopped).filter((id): id is string => typeof id === 'string'),
          words: list(parsed.state?.words).filter(isWords)
        }, now())
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (strict || !(error instanceof SyntaxError))) throw error
        needsBackup = error instanceof SyntaxError
        return { letters: [], stopped: [], words: [] }
      }
    },
    save(state) {
      try {
        if (needsBackup) {
          backupCorruptFileSync(file)
          needsBackup = false
        }
        atomicWriteFileSync(file, JSON.stringify({ version: 1, state: pruneMailbox(state, now()) }), { durable: true })
      } catch (error) {
        console.warn('[session-mailbox] 会话消息没能写盘', error)
      }
    }
  }
}

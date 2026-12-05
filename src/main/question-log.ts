import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { QuestionLogEntry } from '../shared/ipc'
import { isSafeSessionId } from './session-id'
import { YAN_DIR } from './paths'
import { noticeNewerVersionFile } from './persisted-notice'
import { pick } from '../shared/ui-lang'
import { SessionLogStore, unknownFields, type SessionLogDocument } from './session-log-store'

const PER_SESSION_LIMIT = 50
const ENTRY_KEYS = new Set(['id', 'question', 'options', 'answer', 'cancelled', 'at'])

export function questionLogPath(): string {
  return join(YAN_DIR, 'question-log.json')
}

function sanitizeEntry(raw: unknown, sessionId: string, index: number): QuestionLogEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  const question = typeof value.question === 'string' ? value.question.trim() : ''
  const at = Number(value.at)
  if (!question || !Number.isFinite(at) || at <= 0) return null
  const options = Array.isArray(value.options)
    ? value.options.filter((item): item is string => typeof item === 'string')
    : []
  return {
    ...unknownFields(value, ENTRY_KEYS),
    id: typeof value.id === 'string' && value.id ? value.id : createHash('sha256').update(`${sessionId}\0${index}\0${question}\0${at}`).digest('hex').slice(0, 32),
    question,
    options,
    answer: typeof value.answer === 'string' && value.answer.trim() ? value.answer : null,
    cancelled: value.cancelled === true,
    at: Math.floor(at)
  }
}

export class QuestionLogStore extends SessionLogStore<QuestionLogEntry> {
  constructor(file: () => string = questionLogPath) {
    super(file, PER_SESSION_LIMIT, sanitizeEntry, {
      backup: '[question-log] 损坏文件备份失败：',
      write: '[question-log] 写入失败：'
    })
  }

  override list(sessionId: string | undefined | null): QuestionLogEntry[] {
    try {
      return super.list(sessionId)
    } catch (error) {
      console.warn('[question-log] 读取失败，本次按无记录处理：', error instanceof Error ? error.message : error)
      return []
    }
  }

  append(
    sessionId: string | undefined | null,
    entry: Omit<QuestionLogEntry, 'id'> & { id?: string }
  ): QuestionLogEntry[] | null {
    if (!isSafeSessionId(sessionId)) return null
    let doc: SessionLogDocument<QuestionLogEntry>
    try {
      doc = this.read()
    } catch (error) {
      console.warn('[question-log] 读取失败，本条记录未保存：', error instanceof Error ? error.message : error)
      return null
    }
    if (this.unsupported) {
      console.warn('[question-log] the file was written by a newer version; this record was not saved to avoid overwriting it')
      noticeNewerVersionFile('question-log', pick('提问记录由更新版本的砚写入，当前版本不再写入新的提问记录，以免覆盖。请升级到最新版本。', 'The question log was written by a newer version of Inkstone. This version stops adding question records so it does not overwrite it. Please update.'))
      return null
    }
    const list = doc.sessions[sessionId] ?? []
    const next = [...list, { ...entry, id: entry.id ?? randomUUID() }].slice(-PER_SESSION_LIMIT)
    this.write({ ...doc, sessions: { ...doc.sessions, [sessionId]: next } })
    return next
  }
}

export const questionLog = new QuestionLogStore()

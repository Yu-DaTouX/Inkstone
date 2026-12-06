import { copyFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { atomicWriteFileSync } from './atomic-write'
import { isSafeSessionId } from './session-id'

const QUARANTINE_LIMIT = 32
const DOCUMENT_KEYS = new Set(['version', 'sessions'])

type FileStamp = { mtimeMs: number; size: number }

export interface SessionLogDocument<Entry> {
  version: 1
  sessions: Record<string, Entry[]>
}

export function unknownFields(source: object, known: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !known.has(key)))
}

function emptyDocument<Entry>(): SessionLogDocument<Entry> {
  return { version: 1, sessions: {} }
}

class UnsupportedVersionError extends Error {}

export class SessionLogStore<Entry> {
  private cache: (FileStamp & { file: string; doc: SessionLogDocument<Entry>; unsupported: boolean }) | null = null
  private readonly quarantined = new Set<string>()

  constructor(
    protected readonly file: () => string,
    private readonly perSessionLimit: number,
    private readonly sanitizeEntry: (value: unknown, sessionId: string, index: number) => Entry | null,
    private readonly warnings: { backup: string; write: string }
  ) {}

  list(sessionId: string | undefined | null): Entry[] {
    return isSafeSessionId(sessionId) ? this.read().sessions[sessionId] ?? [] : []
  }

  forget(sessionId: string | undefined | null): boolean {
    if (!isSafeSessionId(sessionId)) return false
    let doc: SessionLogDocument<Entry>
    try {
      doc = this.read()
    } catch {
      return false
    }
    if (this.unsupported || !(sessionId in doc.sessions)) return false
    const sessions = { ...doc.sessions }
    delete sessions[sessionId]
    this.write({ ...doc, sessions })
    return true
  }

  protected get unsupported(): boolean {
    return this.cache?.unsupported ?? false
  }

  protected read(): SessionLogDocument<Entry> {
    const file = this.file()
    let stamp: FileStamp
    let raw: string
    try {
      const info = statSync(file)
      stamp = { mtimeMs: info.mtimeMs, size: info.size }
      const cached = this.cache
      if (cached?.file === file && cached.mtimeMs === stamp.mtimeMs && cached.size === stamp.size) return cached.doc
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      this.cache = null
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyDocument()
      throw error
    }
    let doc: SessionLogDocument<Entry>
    let unsupported = false
    try {
      doc = this.sanitizeDocument(JSON.parse(raw))
    } catch (error) {
      unsupported = error instanceof UnsupportedVersionError
      if (!unsupported) this.quarantine(file, stamp)
      doc = emptyDocument()
    }
    this.cache = { file, ...stamp, doc, unsupported }
    return doc
  }

  protected write(doc: SessionLogDocument<Entry>, path?: string): void {
    try {
      const file = path ?? this.file()
      atomicWriteFileSync(file, JSON.stringify(doc))
      const info = statSync(file)
      this.cache = { file, mtimeMs: info.mtimeMs, size: info.size, doc, unsupported: false }
    } catch (error) {
      this.cache = null
      console.warn(this.warnings.write, error instanceof Error ? error.message : error)
    }
  }

  private sanitizeDocument(raw: unknown): SessionLogDocument<Entry> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid session log document')
    const doc = raw as Record<string, unknown>
    if (typeof doc.version === 'number' && Number.isInteger(doc.version) && doc.version > 1) throw new UnsupportedVersionError()
    if (doc.version !== 1 || !doc.sessions || typeof doc.sessions !== 'object' || Array.isArray(doc.sessions)) throw new Error('Invalid session log document')
    const out = { ...unknownFields(doc, DOCUMENT_KEYS), ...emptyDocument<Entry>() }
    for (const [sessionId, list] of Object.entries(doc.sessions)) {
      if (!isSafeSessionId(sessionId) || !Array.isArray(list)) throw new Error('Invalid session log entries')
      const entries = list.map((item, index) => this.sanitizeEntry(item, sessionId, index)).filter((item): item is Entry => item !== null)
      if (entries.length) out.sessions[sessionId] = entries.slice(-this.perSessionLimit)
    }
    return out
  }

  private quarantine(file: string, stamp: FileStamp): void {
    const signature = `${file}|${stamp.mtimeMs}|${stamp.size}`
    if (this.quarantined.has(signature)) return
    this.quarantined.add(signature)
    if (this.quarantined.size > QUARANTINE_LIMIT) {
      const oldest = this.quarantined.values().next().value
      if (oldest !== undefined) this.quarantined.delete(oldest)
    }
    const target = `${file}.corrupt-${Math.round(stamp.mtimeMs)}-${stamp.size}`
    if (existsSync(target)) return
    try {
      copyFileSync(file, target)
    } catch (error) {
      console.warn(this.warnings.backup, error instanceof Error ? error.message : error)
    }
  }
}

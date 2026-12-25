import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildCompactionArchiveMarkdown,
  extractCompactionIdentifiers,
  type CompactionArchiveMessage,
  type CompactionIdentifier
} from '../shared/compaction-archive'
import { YAN_DIR } from './paths'

export interface WrittenCompactionArchive {
  path: string
  identifiers: CompactionIdentifier[]
  messageCount: number
}

function safeSessionDirName(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96) || 'session'
}

export function compactionArchiveDir(sessionId: string, baseDir = YAN_DIR): string {
  return join(baseDir, 'compaction-archive', safeSessionDirName(sessionId))
}

export function listCompactionArchives(sessionId: string, baseDir = YAN_DIR): string[] {
  const dir = compactionArchiveDir(sessionId, baseDir)
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.md'))
      .sort()
      .map((name) => join(dir, name))
  } catch {
    return []
  }
}

/**
 * 压缩前 best-effort 将完整消息和未截断工具输出落盘到本机 Markdown 归档，
 * 任何磁盘错误都不阻塞正常压缩流程。
 */
export function writeCompactionArchive(
  sessionId: string,
  messages: readonly CompactionArchiveMessage[],
  baseDir = YAN_DIR,
  now: Date = new Date()
): WrittenCompactionArchive | null {
  if (!sessionId.trim() || messages.length === 0) return null
  try {
    const dir = compactionArchiveDir(sessionId, baseDir)
    mkdirSync(dir, { recursive: true })
    const existing = readdirSync(dir).filter((name) => name.endsWith('.md')).length
    const seq = String(existing + 1).padStart(3, '0')
    const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const file = join(dir, `${seq}-${stamp}.md`)
    const identifiers = extractCompactionIdentifiers(messages)
    const markdown = buildCompactionArchiveMarkdown(sessionId, messages, identifiers, now)
    writeFileSync(file, markdown, 'utf8')
    return { path: file, identifiers, messageCount: messages.length }
  } catch {
    return null
  }
}

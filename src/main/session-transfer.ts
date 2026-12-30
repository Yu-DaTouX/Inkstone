import { errorMessage } from '../shared/ipc-error'
import { pick } from '../shared/ui-lang'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { copyCodexBinding } from './codex-bindings'
import { atomicWriteFile } from './atomic-write'

export const SESSION_BUNDLE_KIND = 'inkstone-session'
export const SESSION_BUNDLE_VERSION = 1
export const SESSION_TRANSFER_MAX_BYTES = 256 * 1024 * 1024
const LIMIT_MB = SESSION_TRANSFER_MAX_BYTES / 1024 / 1024
export const sessionTooLargeError = (): string => pick(`会话过大，超过单次导出上限 ${LIMIT_MB}MB`, `Session is too large; exceeds the ${LIMIT_MB}MB export limit`)

export interface SessionBundle {
  v: 1
  kind: typeof SESSION_BUNDLE_KIND
  exportedAt: number
  fileName: string
  sourceSessionId?: string
  content: string
}

export interface SessionTransferOptions {
  now?: () => number
  newId?: () => string
  cwd?: string
}

export type ExportSessionResult =
  | { ok: true; path: string; bytes: number; sourceSessionId?: string }
  | { ok: false; error: string }

export type ImportSessionResult =
  | { ok: true; path: string; sessionId: string; renamedFrom?: string }
  | { ok: false; error: string }

const READ_CHUNK = 256 * 1024
// 正文以外的字段都很短；外壳超过这个长度就不是本程序写出的会话包
const SHELL_MAX_CHARS = 1024 * 1024

class TransferError extends Error {
  constructor(readonly kind: 'too-large' | 'parse' | 'invalid' | 'header' | 'changed', message: string = kind) {
    super(message)
  }
}

function readText(path: string): AsyncIterable<string> {
  return createReadStream(path, { encoding: 'utf8', highWaterMark: READ_CHUNK }) as AsyncIterable<string>
}

// 按 \n 切行，保留行内的 \r；最后一段没有换行时 newline 为 false（空段不产出）
// 只在新到的块里找换行：对累积的长行反复 indexOf 会把超长行扫成平方级
async function* linesOf(pieces: AsyncIterable<string>): AsyncGenerator<{ line: string; newline: boolean }> {
  let parts: string[] = []
  for await (const piece of pieces) {
    let start = 0
    for (let at = piece.indexOf('\n'); at >= 0; at = piece.indexOf('\n', start)) {
      parts.push(piece.slice(start, at))
      yield { line: parts.length === 1 ? parts[0] : parts.join(''), newline: true }
      parts = []
      start = at + 1
    }
    if (start < piece.length) parts.push(start ? piece.slice(start) : piece)
  }
  const rest = parts.join('')
  if (rest) yield { line: rest, newline: false }
}

interface SessionHeader {
  data: Record<string, unknown> & { id: string }
  line: number
}

// 与旧版整段扫描同一规则：含 "session" 或 \u 的行才解析，会话头必须唯一且 id 非空
function headerOf(line: string): Record<string, unknown> & { id: string } | null | undefined {
  if (!line.includes('"session"') && !line.includes('\\u')) return undefined
  let parsed: Record<string, unknown> | null
  try {
    parsed = JSON.parse(line) as Record<string, unknown> | null
  } catch {
    return undefined
  }
  if (parsed?.type !== 'session') return undefined
  return typeof parsed.id === 'string' && parsed.id.trim() ? { ...parsed, id: parsed.id } : null
}

async function scanSessionHeader(pieces: AsyncIterable<string>): Promise<SessionHeader | undefined> {
  let header: SessionHeader | undefined
  let index = 0
  for await (const { line } of linesOf(pieces)) {
    const data = headerOf(line)
    if (data === null || (data && header)) return undefined
    if (data) header = { data, line: index }
    index += 1
  }
  return header
}

export function readSessionId(content: string): string | undefined {
  let header: string | undefined
  for (const line of content.split('\n')) {
    const data = headerOf(line)
    if (data === null || (data && header !== undefined)) return undefined
    if (data) header = data.id
  }
  return header
}

async function* bundleChunks(sessionFilePath: string, meta: Omit<SessionBundle, 'content'>, totals: { bytes: number }): AsyncGenerator<string> {
  // 与 JSON.stringify(bundle, null, 2) 逐字节一致：content 放最后，正文按块转义后直接写出
  const head = `${JSON.stringify(meta, null, 2).slice(0, -2)},\n  "content": "`
  let written = Buffer.byteLength(head, 'utf8')
  yield head
  for await (const chunk of readText(sessionFilePath)) {
    totals.bytes += Buffer.byteLength(chunk, 'utf8')
    const escaped = JSON.stringify(chunk).slice(1, -1)
    written += Buffer.byteLength(escaped, 'utf8')
    if (written + 3 > SESSION_TRANSFER_MAX_BYTES) throw new TransferError('too-large')
    yield escaped
  }
  yield '"\n}'
}

export async function exportSession(
  sessionFilePath: string,
  targetPath: string,
  options: SessionTransferOptions = {}
): Promise<ExportSessionResult> {
  if (!sessionFilePath || !existsSync(sessionFilePath)) return { ok: false, error: pick(`会话文件不存在：${sessionFilePath}`, `Session file not found: ${sessionFilePath}`) }
  if (!targetPath) return { ok: false, error: pick('缺少导出目标路径', 'Missing export target path') }
  let sourceSessionId: string | undefined
  try {
    if ((await stat(sessionFilePath)).size > SESSION_TRANSFER_MAX_BYTES) return { ok: false, error: sessionTooLargeError() }
    sourceSessionId = (await scanSessionHeader(readText(sessionFilePath)))?.data.id
  } catch (error) {
    return { ok: false, error: pick(`读取会话失败：${errorMessage(error)}`, `Failed to read session: ${errorMessage(error)}`) }
  }
  const meta = {
    v: SESSION_BUNDLE_VERSION,
    kind: SESSION_BUNDLE_KIND,
    exportedAt: (options.now ?? Date.now)(),
    fileName: basename(sessionFilePath),
    ...(sourceSessionId ? { sourceSessionId } : {})
  } as const
  const file = targetPath.toLowerCase().endsWith('.json') ? targetPath : `${targetPath}.inkstone-session.json`
  const totals = { bytes: 0 }
  try {
    await atomicWriteFile(file, bundleChunks(sessionFilePath, meta, totals))
  } catch (error) {
    if (error instanceof TransferError && error.kind === 'too-large') return { ok: false, error: sessionTooLargeError() }
    return { ok: false, error: pick(`写出会话包失败：${errorMessage(error)}`, `Failed to write session bundle: ${errorMessage(error)}`) }
  }
  return { ok: true, path: file, bytes: totals.bytes, ...(sourceSessionId ? { sourceSessionId } : {}) }
}

const CONTENT_KEY = /"content"\s*:\s*"/g
const CLOSING_QUOTE = /(?<!\\)(?:\\\\)*"/g

// 正文转义块的安全切点：不切在半个转义序列里（\u 需要后面 4 位）
function safeCut(text: string): number {
  const at = text.lastIndexOf('\\')
  if (at < 0 || at < text.length - 6) return text.length
  let run = 0
  while (at - run >= 0 && text[at - run] === '\\') run += 1
  // 连续反斜杠为偶数时都已成对；奇数时最后一个是转义的开头
  if (run % 2 === 0) return text.length
  const need = text[at + 1] === 'u' ? 6 : 2
  return text.length - at >= need ? text.length : at
}

function decodePiece(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string
  } catch (error) {
    throw new TransferError('parse', errorMessage(error))
  }
}

// 流式解出会话包里的正文；正文以外的部分拼成一个小 JSON 交给原生解析校验整体结构
async function* bundleContent(bundlePath: string): AsyncGenerator<string> {
  let phase: 'shell' | 'content' | 'tail' = 'shell'
  let shell = ''
  let searched = 0
  let carry = ''
  let tail = ''
  let produced = false
  for await (const chunk of readText(bundlePath)) {
    let text = chunk
    if (phase === 'shell') {
      shell += text
      text = ''
      CONTENT_KEY.lastIndex = Math.max(0, searched - 32)
      for (let match = CONTENT_KEY.exec(shell); match; match = CONTENT_KEY.exec(shell)) {
        try {
          JSON.parse(`${shell.slice(0, match.index)}"content":""}`)
        } catch {
          continue
        }
        const valueStart = match.index + match[0].length
        text = shell.slice(valueStart)
        shell = shell.slice(0, valueStart)
        phase = 'content'
        break
      }
      if (phase === 'shell') {
        searched = shell.length
        if (shell.length > SHELL_MAX_CHARS) throw new TransferError('invalid')
        continue
      }
    }
    if (phase === 'content') {
      const buffer = carry + text
      CLOSING_QUOTE.lastIndex = 0
      const end = CLOSING_QUOTE.exec(buffer)
      if (end) {
        const quote = end.index + end[0].length - 1
        const piece = decodePiece(buffer.slice(0, quote))
        if (piece) { produced = true; yield piece }
        carry = ''
        tail = buffer.slice(quote)
        phase = 'tail'
      } else {
        const cut = safeCut(buffer)
        carry = buffer.slice(cut)
        const piece = decodePiece(buffer.slice(0, cut))
        if (piece) { produced = true; yield piece }
      }
      continue
    }
    tail += text
    if (tail.length > SHELL_MAX_CHARS) throw new TransferError('invalid')
  }
  if (phase === 'shell') {
    try {
      JSON.parse(shell)
    } catch (error) {
      throw new TransferError('parse', errorMessage(error))
    }
    throw new TransferError('invalid')
  }
  if (phase === 'content') throw new TransferError('parse', pick('会话包在正文中途结束', 'The bundle ends inside its content'))
  let meta: Partial<SessionBundle> | null
  try {
    meta = JSON.parse(shell + tail) as Partial<SessionBundle> | null
  } catch (error) {
    throw new TransferError('parse', errorMessage(error))
  }
  if (!meta || meta.v !== SESSION_BUNDLE_VERSION || meta.kind !== SESSION_BUNDLE_KIND || meta.content !== '' || !produced) {
    throw new TransferError('invalid')
  }
}

const WRITE_BATCH_CHARS = 512 * 1024

async function* rewrittenContent(bundlePath: string, header: SessionHeader, updated: string): AsyncGenerator<string> {
  let index = 0
  let batch: string[] = []
  let size = 0
  for await (const { line, newline } of linesOf(bundleContent(bundlePath))) {
    let out = line
    if (index === header.line) {
      if (headerOf(line)?.id !== header.data.id) throw new TransferError('changed')
      out = updated
    }
    index += 1
    batch.push(out)
    if (newline) batch.push('\n')
    size += out.length + 1
    if (size >= WRITE_BATCH_CHARS) {
      yield batch.join('')
      batch = []
      size = 0
    }
  }
  if (index <= header.line) throw new TransferError('changed')
  if (batch.length) yield batch.join('')
}

function importError(error: unknown): string {
  if (error instanceof TransferError) {
    if (error.kind === 'parse') return pick(`会话包解析失败：${error.message}`, `Failed to parse session bundle: ${error.message}`)
    if (error.kind === 'invalid') return pick('不是有效的砚会话包', 'Not a valid Inkstone session bundle')
    if (error.kind === 'header') return pick('会话包缺少唯一有效的 session 头', 'Session bundle lacks exactly one valid session header')
    if (error.kind === 'changed') return pick('会话包在导入过程中被改动，请重试', 'The bundle changed during import; try again')
  }
  return pick(`会话包解析失败：${errorMessage(error)}`, `Failed to parse session bundle: ${errorMessage(error)}`)
}

export async function importSession(
  bundlePath: string,
  sessionsDir: string,
  options: SessionTransferOptions = {}
): Promise<ImportSessionResult> {
  if (!bundlePath || !existsSync(bundlePath)) return { ok: false, error: pick(`会话包不存在：${bundlePath}`, `Session bundle not found: ${bundlePath}`) }
  if (!sessionsDir) return { ok: false, error: pick('缺少会话目录', 'Missing sessions folder') }
  const size = await stat(bundlePath).then(
    (info) => info.size,
    () => 0
  )
  if (size > SESSION_TRANSFER_MAX_BYTES) return { ok: false, error: pick(`会话包过大，超过导入上限 ${LIMIT_MB}MB`, `Session bundle is too large; exceeds the ${LIMIT_MB}MB import limit`) }
  // 第一遍只校验并找会话头，第二遍边解码边写；两遍都不在内存里留整份正文
  let header: SessionHeader | undefined
  try {
    header = await scanSessionHeader(bundleContent(bundlePath))
  } catch (error) {
    return { ok: false, error: importError(error) }
  }
  if (!header) return { ok: false, error: importError(new TransferError('header')) }
  const nextId = options.newId ?? (() => randomUUID())
  const originalId = header.data.id
  let sessionId = ''
  let file = ''
  for (let attempt = 0; attempt < 5; attempt++) {
    sessionId = nextId()
    if (sessionId === originalId) continue
    file = join(sessionsDir, `${sessionId}.jsonl`)
    if (!existsSync(file)) break
    file = ''
  }
  if (!file) return { ok: false, error: pick('生成新会话名失败（目标目录已有同名文件）', 'Failed to create a new session name (file already exists)') }
  if (typeof sessionId !== 'string' || !sessionId.trim()) return { ok: false, error: pick('改写会话 session 头失败', 'Failed to rewrite the session header') }
  const updated = JSON.stringify({ ...header.data, id: sessionId, ...(options.cwd ? { cwd: options.cwd } : {}) })
  try {
    await mkdir(sessionsDir, { recursive: true })
    await copyCodexBinding(originalId, sessionId)
    await atomicWriteFile(file, rewrittenContent(bundlePath, header, updated))
  } catch (error) {
    if (error instanceof TransferError) return { ok: false, error: importError(error) }
    return { ok: false, error: pick(`写出会话失败：${errorMessage(error)}`, `Failed to write session: ${errorMessage(error)}`) }
  }
  return { ok: true, path: file, sessionId, ...(originalId ? { renamedFrom: originalId } : {}) }
}

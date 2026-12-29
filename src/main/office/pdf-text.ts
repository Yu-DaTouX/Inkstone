import { openPdfDocument } from '../search/pdf-content'
import { pick } from '../../shared/ui-lang'

export type PdfParseStatus = 'ok' | 'unsupported' | 'failed'

export interface ParseOutcome {
  status: PdfParseStatus
  text?: string
  pages?: number
  note: string
}

export const MAX_PDF_BYTES = 64 * 1024 * 1024
export const MAX_PDF_PAGES = 500
export const MAX_PDF_TEXT_CHARS = 4 * 1024 * 1024
const MIN_TEXT_CHARS = 20

function pdfErrorNote(error: unknown, encryptedFallback = false): string {
  const name = (error as { name?: string } | null | undefined)?.name
  if (name === 'PasswordException' || encryptedFallback) {
    return pick('PDF 已加密，无法提取正文', 'PDF is encrypted; text cannot be extracted')
  }
  if (name === 'InvalidPDFException') {
    return pick('PDF 无法解析（文件可能损坏），已作为附件保留', 'PDF could not be parsed (the file may be corrupted); kept as an attachment')
  }
  if (name === 'MissingPDFException') {
    return pick('PDF 内容不完整（缺少必要的对象），已作为附件保留', 'PDF is incomplete (missing required objects); kept as an attachment')
  }
  if (name === 'UnexpectedResponseException') {
    return pick('PDF 读取失败，已作为附件保留', 'Failed to read PDF; kept as an attachment')
  }
  const detail = error instanceof Error ? error.message : String(error)
  return pick(`PDF 解析失败：${detail}`, `PDF parsing failed: ${detail}`)
}

function declaresEncryption(buf: Buffer): boolean {
  const needle = Buffer.from('/Encrypt', 'latin1')
  for (let at = buf.indexOf(needle); at >= 0; at = buf.indexOf(needle, at + 1)) {
    const next = buf[at + needle.length]
    if (next !== undefined && !/[A-Za-z0-9_]/.test(String.fromCharCode(next))) return true
  }
  return false
}

export async function parsePdfBuffer(buf: Buffer): Promise<ParseOutcome> {
  if (buf.byteLength > MAX_PDF_BYTES) {
    const limitMb = Math.round(MAX_PDF_BYTES / 1024 / 1024)
    return {
      status: 'unsupported',
      note: pick(`PDF 超过 ${limitMb}MB，仅作为附件保留`, `PDF exceeds ${limitMb}MB; kept as an attachment only`)
    }
  }
  if (!buf.subarray(0, 1024).toString('latin1').includes('%PDF-')) {
    return { status: 'failed', note: pick('不是 PDF（缺少 %PDF- 文件头）', 'Not a PDF (missing %PDF- header)') }
  }
  const hasEncryptDict = declaresEncryption(buf)

  let opened: Awaited<ReturnType<typeof openPdfDocument>>
  try {
    opened = await openPdfDocument(buf)
  } catch (error) {
    return { status: 'failed', note: pdfErrorNote(error, hasEncryptDict) }
  }

  try {
    const pages = opened.doc.numPages
    if (!pages) {
      return { status: 'failed', pages, note: pick('PDF 里没有页面（文件可能损坏）', 'PDF has no pages (the file may be corrupted)') }
    }
    const blocks: string[] = []
    let chars = 0
    let processed = 0
    let truncated = false
    for (let page = 1; page <= pages; page += 1) {
      if (page > MAX_PDF_PAGES || chars >= MAX_PDF_TEXT_CHARS) {
        truncated = true
        break
      }
      const pdfPage = await opened.doc.getPage(page)
      let body = ''
      try {
        const content = await pdfPage.getTextContent()
        body = content.items
          .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
          .join('')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .join('\n')
      } finally {
        pdfPage.cleanup()
      }
      processed = page
      if (!body) continue
      const room = MAX_PDF_TEXT_CHARS - chars
      if (body.length >= room) {
        blocks.push(body.slice(0, room))
        chars = MAX_PDF_TEXT_CHARS
        truncated = true
        break
      }
      blocks.push(body)
      chars += body.length
    }

    const text = blocks.join('\n\n').trim()
    if (text.length < MIN_TEXT_CHARS) {
      if (hasEncryptDict) return { status: 'failed', pages, note: pdfErrorNote(null, true) }
      return {
        status: 'unsupported',
        pages,
        note: pick('PDF 里没有可提取的文本层（扫描件或纯图片页），已作为附件保留', 'PDF has no extractable text layer (scanned or image-only); kept as an attachment')
      }
    }
    const suffix = truncated ? pick('（页数或正文超出上限，已截断）', ' (truncated at page/text limit)') : ''
    const count = truncated
      ? pick(`已处理 ${processed} 页，共 ${pages} 页`, `Processed ${processed} of ${pages} pages`)
      : pick(`已提取正文：${pages} 页`, `Extracted text: ${pages} page(s)`)
    return { status: 'ok', text, pages, note: `${count}${pick('；纯文本，不含排版与图片', '; plain text without layout or images')}${suffix}` }
  } catch (error) {
    return { status: 'failed', note: pdfErrorNote(error, hasEncryptDict) }
  } finally {
    await opened.close().catch(() => undefined)
  }
}

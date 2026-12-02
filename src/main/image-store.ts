import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileUrl } from '../shared/file-url'
import { resolveImageMime } from '../shared/image-mime'

function extOf(mimeType: string): string | null {
  const m = mimeType.toLowerCase()
  if (m.includes('png')) return 'png'
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg'
  if (m.includes('webp')) return 'webp'
  if (m.includes('gif')) return 'gif'
  return null
}

export function imageFile(dir: string, mimeType: string, data: string): string | null {
  const ext = extOf(resolveImageMime(mimeType, data))
  return ext ? join(dir, `${createHash('sha1').update(data, 'latin1').digest('hex')}.${ext}`) : null
}

function decodedLength(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return Math.floor(data.length * 3 / 4) - padding
}

function storedSize(file: string): number {
  try { return statSync(file).size } catch { return -1 }
}

export function localizeImage(dir: string, mimeType: string, data: string): string {
  const file = imageFile(dir, mimeType, data)
  if (!file) return ''
  if (storedSize(file) === decodedLength(data)) return fileUrl(file)
  const expected = Buffer.from(data, 'base64')
  if (storedSize(file) === expected.length) return fileUrl(file)
  mkdirSync(dir, { recursive: true })
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, expected, { flag: 'wx' })
    try { renameSync(temp, file) }
    catch (error) {
      try { unlinkSync(file) } catch { }
      renameSync(temp, file)
    }
  } finally {
    try { unlinkSync(temp) } catch { }
  }
  return fileUrl(file)
}

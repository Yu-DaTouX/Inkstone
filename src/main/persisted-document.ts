import { constants, copyFileSync } from 'node:fs'
import { copyFile, readFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { atomicWriteFile } from './atomic-write'
import { pick } from '../shared/ui-lang'

export function parsePersistedDocument(text: string, fields: Record<string, 'array' | 'object'>): Record<string, unknown> {
  return validatePersistedDocument(JSON.parse(text), fields)
}

export function validatePersistedDocument(value: unknown, fields: Record<string, 'array' | 'object'>): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(pick('持久文档必须是对象，已拒绝覆盖', 'A persisted document must be an object. Refusing to overwrite'))
  const document = value as Record<string, unknown>
  if (document.version !== undefined && document.version !== 1) throw new Error(pick('持久文档版本不受支持，已拒绝覆盖', 'Unsupported persisted document version. Refusing to overwrite'))
  for (const [field, type] of Object.entries(fields)) {
    const item = document[field]
    if (type === 'array' ? !Array.isArray(item) : !item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(pick(`持久文档字段 ${field} 格式无效，已拒绝覆盖`, `Invalid persisted document field ${field}. Refusing to overwrite`))
    }
  }
  return document
}

function corruptPath(file: string): string {
  return `${file}.corrupt-${Date.now()}-${randomBytes(3).toString('hex')}`
}

export function backupCorruptFileSync(file: string): void {
  copyFileSync(file, corruptPath(file), constants.COPYFILE_EXCL)
}

export async function backupCorruptOnce(file: string, text: string): Promise<void> {
  const hash = createHash('sha256').update(text).digest('hex')
  try {
    await copyFile(file, `${file}.corrupt-${hash}.bak`, constants.COPYFILE_EXCL)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

export async function backupCorruptFile(file: string): Promise<string> {
  const target = corruptPath(file)
  await copyFile(file, target, constants.COPYFILE_EXCL)
  return target
}

export async function readOptionalText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function writeIfUnchanged(file: string, snapshot: string | null, text: string): Promise<void> {
  if (snapshot !== null && await readOptionalText(file) !== snapshot) {
    throw new Error(pick('目标文件在替换前发生了变化，已放弃写入', 'Target file changed before replacement; write abandoned'))
  }
  await atomicWriteFile(file, text, { createOnly: snapshot === null, strictReplace: true })
}

export async function createIfMissing(file: string, text: string): Promise<boolean> {
  try {
    await atomicWriteFile(file, text, { createOnly: true })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

export async function readStrictJson<T>(file: string, parse: (value: unknown, text: string) => T, empty: () => T): Promise<T> {
  const text = await readOptionalText(file)
  if (text === null) return empty()
  let value: unknown
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    // JSON.parse 的错误可能含有原文片段。
    throw new SyntaxError(file)
  }
  return parse(value, text)
}

export async function readPersistedJson<T>(file: string, parse: (value: unknown) => T, empty: () => T, onRecovered?: (backup: string) => Promise<void>): Promise<T> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty()
    throw error
  }
  let value: unknown
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    let backup: string
    try {
      backup = await backupCorruptFile(file)
    } catch (backupError) {
      throw new Error(
        pick(`文件已损坏且无法备份，已拒绝覆盖：${file}（${backupError instanceof Error ? backupError.message : String(backupError)}）`, `The file is corrupt and could not be backed up. Refusing to overwrite: ${file} (${backupError instanceof Error ? backupError.message : String(backupError)})`),
        { cause: backupError }
      )
    }
    await onRecovered?.(backup)
    return empty()
  }
  return parse(value)
}

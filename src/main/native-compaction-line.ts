import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { delay } from '../shared/delay'
import { pick } from '../shared/ui-lang'
import { PI_AGENT_DIR, YAN_DIR } from './paths'
import { atomicWriteFile } from './atomic-write'
import { readPersistedJson } from './persisted-document'
import { withPiSettingsFileLock } from './pi-settings-file-lock'

export type Json = Record<string, unknown>

const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)

export async function readJson(path: string): Promise<Json | undefined> {
  try {
    const parsed = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) as unknown
    return isObj(parsed) ? parsed : undefined
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? {} : undefined
  }
}

export async function writeAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  try {
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(tmp, path)
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
}

let queue: Promise<unknown> = Promise.resolve()

export function withPiSettingsLock<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run)
  queue = next.catch(() => undefined)
  return next
}

const SETTINGS_RETRY_ATTEMPTS = 5
const SETTINGS_RETRY_DELAY_MS = 20

function isRetryableWriteError(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException)?.code
  return code === 'EPERM' || code === 'EBUSY'
}

type SettingsModifyOutcome<T> = { next: Json; result: T } | { result: T }

export function modifyPiSettings<T>(
  file: string,
  modify: (settings: Json | undefined) => SettingsModifyOutcome<T>
): Promise<T> {
  return withPiSettingsFileLock(file, async () => {
    for (let attempt = 1; ; attempt++) {
      const settings = await readJson(file)
      const outcome = modify(settings)
      if (!('next' in outcome)) return outcome.result
      try {
        await writeAtomic(file, outcome.next)
        return outcome.result
      } catch (e) {
        if (attempt >= SETTINGS_RETRY_ATTEMPTS || !isRetryableWriteError(e)) throw e
        await delay(SETTINGS_RETRY_DELAY_MS * attempt)
      }
    }
  })
}

export function clearOwnedLines(
  settings: Json,
  owned: Record<string, number>
): { settings: Json; owned: Record<string, number> } | undefined {
  const keys = Object.keys(owned)
  if (keys.length === 0) return undefined
  const compaction: Json = isObj(settings.compaction) ? { ...settings.compaction } : {}
  const overrides: Json = isObj(compaction.modelOverrides) ? { ...compaction.modelOverrides } : {}
  let changed = false
  for (const key of keys) {
    const entry = isObj(overrides[key]) ? { ...(overrides[key] as Json) } : undefined
    if (!entry || entry.reserveTokens !== owned[key]) continue
    delete entry.reserveTokens
    if (Object.keys(entry).length > 0) overrides[key] = entry
    else delete overrides[key]
    changed = true
  }
  if (!changed) return { settings, owned: {} }
  if (Object.keys(overrides).length > 0) compaction.modelOverrides = overrides
  else delete compaction.modelOverrides
  const next = { ...settings }
  if (Object.keys(compaction).length > 0) next.compaction = compaction
  else delete next.compaction
  return { settings: next, owned: {} }
}

export function clearOwnedNativeCompactionLines(): Promise<void> {
  const run = async (): Promise<void> => {
    const file = join(PI_AGENT_DIR, 'settings.json')
    const recordFile = join(YAN_DIR, 'compaction-lines.json')
    const owned = await readPersistedJson<Record<string, number>>(
      recordFile,
      (value) => {
        if (!isObj(value)) throw new Error(pick(`${recordFile} 不是 JSON 对象，已拒绝覆盖`, `${recordFile} is not a JSON object. Refusing to overwrite`))
        return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
      },
      () => ({}),
      async (backup) => {
        console.warn(`[native-compaction-line] ${recordFile} was corrupt and was backed up to ${backup}; the record of reserveTokens overrides written by Inkstone is lost, so overrides already in settings.json are left as they are`)
        await atomicWriteFile(recordFile, '{}\n').catch((error) => console.warn(`[native-compaction-line] could not write an empty ${recordFile} after the backup`, error))
      }
    )
    if (Object.keys(owned).length === 0) return
    const cleared = await modifyPiSettings<{ cleared: boolean }>(file, (settings) => {
      if (!settings) return { result: { cleared: false } }
      const result = clearOwnedLines(settings, owned)
      if (!result) return { result: { cleared: false } }
      return result.settings === settings
        ? { result: { cleared: true } }
        : { next: result.settings, result: { cleared: true } }
    })
    if (cleared.cleared) await atomicWriteFile(recordFile, '{}\n')
  }
  return withPiSettingsLock(run)
}

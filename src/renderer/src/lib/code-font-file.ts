export const CODE_FONT_FILE_ACCEPT = '.ttf,.woff2'
export const CODE_FONT_FILE_MAX_MIB = 16
const MAX_BYTES = CODE_FONT_FILE_MAX_MIB * 1024 * 1024
const STORE = 'fonts'
const KEY = 'code'

interface FontRecord {
  name: string
  bytes: ArrayBuffer
}

interface LoadedCodeFont {
  name: string
  face: FontFace
}

interface FontState {
  database?: Promise<IDBDatabase>
  hydration?: Promise<void>
  current: LoadedCodeFont | null
  generation: number
  listeners: Set<() => void>
}

const shared = Symbol.for('inkstone.codeFontFile')
const state: FontState = ((globalThis as Record<symbol, FontState | undefined>)[shared] ??= { current: null, generation: 0, listeners: new Set() })

function openDatabase(): Promise<IDBDatabase> {
  return state.database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('inkstone-local-fonts', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).catch((error: unknown) => {
    state.database = undefined
    throw error
  })
}

async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const request = action(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
  })
}

function accepted(name: string, size: number): boolean {
  return /\.(ttf|woff2)$/i.test(name) && size >= 16 && size <= MAX_BYTES
}

async function loadFace(record: FontRecord): Promise<LoadedCodeFont> {
  const { name, bytes } = record
  if (typeof name !== 'string' || !(bytes instanceof ArrayBuffer) || !accepted(name, bytes.byteLength)) throw new Error('Unsupported font file')
  const header = new DataView(bytes).getUint32(0)
  const tables = new DataView(bytes).getUint16(4)
  const valid = /\.ttf$/i.test(name)
    ? header === 0x00010000 && tables > 0 && tables < 128
    : header === 0x774f4632 && bytes.byteLength >= 48 && new DataView(bytes).getUint16(12) > 0
  if (!valid) throw new Error('Invalid font file')
  const face = new FontFace(`Inkstone Code File ${++state.generation}`, bytes)
  await Promise.race([
    face.load(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Font load timed out')), 4000))
  ])
  return { name, face }
}

function activate(loaded: LoadedCodeFont | null): void {
  const previous = state.current
  if (loaded) document.fonts.add(loaded.face)
  state.current = loaded
  for (const notify of state.listeners) notify()
  if (previous) document.fonts.delete(previous.face)
}

export function loadSavedCodeFont(): Promise<void> {
  return state.hydration ??= transact<FontRecord | undefined>('readonly', (store) => store.get(KEY)).then(async (record) => {
    if (record) activate(await loadFace(record))
  }).catch(() => undefined)
}

export function getCodeFontFile(): LoadedCodeFont | null {
  return state.current
}

export function subscribeCodeFontFile(notify: () => void): () => void {
  state.listeners.add(notify)
  return () => state.listeners.delete(notify)
}

export async function importCodeFontFile(file: File): Promise<void> {
  if (!accepted(file.name, file.size)) throw new Error('Unsupported font file')
  await loadSavedCodeFont()
  const record = { name: file.name, bytes: await file.arrayBuffer() }
  const loaded = await loadFace(record)
  await transact('readwrite', (store) => store.put(record, KEY))
  activate(loaded)
}

export async function removeCodeFontFile(): Promise<void> {
  await loadSavedCodeFont()
  await transact('readwrite', (store) => store.delete(KEY))
  activate(null)
}

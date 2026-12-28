const PREFS = 'yan.boot.media'
const STORE = 'media'
const KEY = 'splash'
const IMAGES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const VIDEOS = ['video/mp4', 'video/webm']
export const BOOT_ACCEPT = [...VIDEOS, ...IMAGES].join(',')

export interface BootOptions {
  enabled: boolean
  fit: 'cover' | 'contain'
  effect: 'fade' | 'zoom' | 'none'
  size: number
}

export interface BootMedia {
  name: string
  file: Blob
  poster: Blob
}

export function bootOptions(value?: Partial<BootOptions> | null): BootOptions {
  return {
    enabled: value?.enabled === true,
    fit: value?.fit === 'contain' ? 'contain' : 'cover',
    effect: value?.effect === 'zoom' || value?.effect === 'none' ? value.effect : 'fade',
    size: typeof value?.size === 'number' && Number.isFinite(value.size) ? Math.max(65, Math.min(145, Math.round(value.size))) : 100
  }
}

export function readBootOptions(): BootOptions {
  try { return bootOptions(JSON.parse(localStorage.getItem(PREFS) ?? 'null')) } catch { return bootOptions() }
}

export function saveBootOptions(options: BootOptions): void {
  localStorage.setItem(PREFS, JSON.stringify(options))
}

export function isBootVideo(file: Blob): boolean {
  return VIDEOS.includes(file.type)
}

export function bootFileError(file: Blob): 'format' | 'size' | null {
  const video = isBootVideo(file)
  if ((!video && !IMAGES.includes(file.type)) || !file.size) return 'format'
  return file.size > (video ? 20 : 5) * 1024 * 1024 ? 'size' : null
}

// Blob 和静态首帧同一笔事务替换，关闭开关只改偏好，不删除素材。
export function bootMedia(update?: BootMedia | null): Promise<BootMedia | null> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('inkstone-boot-media', 1)
    open.onupgradeneeded = () => open.result.createObjectStore(STORE)
    open.onerror = () => reject(open.error)
    open.onblocked = () => reject(new Error('Boot media unavailable'))
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction(STORE, update === undefined ? 'readonly' : 'readwrite')
        const store = tx.objectStore(STORE)
        const request = update === undefined ? store.get(KEY) : update ? store.put(update, KEY) : store.delete(KEY)
        tx.onabort = () => reject(tx.error)
        tx.oncomplete = () => {
          const item = update === undefined ? request.result as BootMedia | undefined : update
          if (!item) return resolve(null)
          if (typeof item.name !== 'string' || !(item.file instanceof Blob) || bootFileError(item.file) ||
              !(item.poster instanceof Blob) || item.poster.type !== 'image/png') return reject(new Error('Invalid boot media'))
          resolve(item)
        }
      } catch (error) { reject(error) } finally { db.close() }
    }
  })
}

export function mountBootMedia(
  host: HTMLElement, media: BootMedia, options: BootOptions, reduced: boolean,
  ready: () => void, failed: () => void
): () => void {
  const video = isBootVideo(media.file)
  const node = video && !reduced ? document.createElement('video') : new Image()
  const url = URL.createObjectURL(reduced ? media.poster : media.file)
  let alive = true
  const fail = (): void => { if (alive) failed() }
  const show = (): void => {
    if (!alive) return
    node.dataset.effect = reduced ? 'none' : options.effect
    node.hidden = false
    ready()
  }
  node.className = video ? 'boot-media boot-video' : 'boot-media'
  node.hidden = true
  if (video) node.style.objectFit = options.fit
  else node.style.setProperty('--boot-scale', String(options.size / 100))
  node.onerror = fail
  if (node instanceof HTMLVideoElement) {
    node.muted = true
    node.loop = true
    node.playsInline = true
    node.onloadeddata = show
    node.src = url
    void node.play().catch(fail)
  } else {
    node.alt = ''
    node.onload = show
    node.src = url
  }
  host.append(node)
  return () => {
    alive = false
    if (node instanceof HTMLVideoElement) node.pause()
    node.remove()
    node.removeAttribute('src')
    if (node instanceof HTMLVideoElement) node.load()
    URL.revokeObjectURL(url)
  }
}

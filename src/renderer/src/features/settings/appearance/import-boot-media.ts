import { bootFileError, isBootVideo, type BootMedia } from '../../../lib/boot-media'

async function firstFrame(file: File, url: string): Promise<HTMLVideoElement | ImageBitmap> {
  if (!isBootVideo(file)) return createImageBitmap(file)
  const video = document.createElement('video')
  video.muted = true
  video.preload = 'auto'
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      video.removeAttribute('src')
      video.load()
      reject(new Error('Video decode timeout'))
    }, 8000)
    video.onloadeddata = () => { clearTimeout(timer); resolve() }
    video.onerror = () => { clearTimeout(timer); reject(new Error('Unsupported video')) }
    video.src = url
  })
  return video
}

export async function importBootMedia(file: File): Promise<BootMedia> {
  const error = bootFileError(file)
  if (error) throw new Error(error)
  const url = URL.createObjectURL(file)
  let frame: HTMLVideoElement | ImageBitmap | undefined
  try {
    frame = await firstFrame(file, url)
    const w = frame instanceof ImageBitmap ? frame.width : frame.videoWidth
    const h = frame instanceof ImageBitmap ? frame.height : frame.videoHeight
    if (!w || !h || w * h > 16777216) throw new Error('resolution')
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1280 / Math.max(w, h))
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas unavailable')
    context.drawImage(frame, 0, 0, canvas.width, canvas.height)
    const poster = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('No poster')), 'image/png')
    })
    // 使用独立副本，而不是可能仍指向用户磁盘路径的 File。
    return { name: file.name, file: new Blob([await file.arrayBuffer()], { type: file.type }), poster }
  } finally {
    if (frame instanceof ImageBitmap) frame.close()
    else if (frame) { frame.removeAttribute('src'); frame.load() }
    URL.revokeObjectURL(url)
  }
}

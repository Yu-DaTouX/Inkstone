// 系统缩放 125%/150% 时，2px 的格子落在半个物理像素上，取整后会变成 2×3 之类的长方形。
// 这里按物理像素取整格子与间距再换回 CSS 像素，所有格子宽高一致；5×5 与 3×3 外框尽量等大。
export interface PixelSnap {
  gap: number
  cell5: number
  cell3: number
}

export function pixelSnap(dpr: number, scale = 1): PixelSnap {
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  const gap = Math.max(1, Math.round(scale * d))
  const cell5 = Math.max(1, Math.round(2 * scale * d))
  const cell3 = Math.max(1, Math.round((cell5 * 5 + gap * 4 - gap * 2) / 3))
  return { gap, cell5, cell3 }
}

export function pixelSnapVars(dpr: number, scale = 1): Record<string, string> {
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  const { gap, cell5, cell3 } = pixelSnap(d, scale)
  const css = (devicePx: number): string => `${devicePx / d}px`
  return { '--px-gap': css(gap), '--px-cell-5': css(cell5), '--px-cell-3': css(cell3) }
}

interface SnapHost {
  devicePixelRatio?: number
  matchMedia?: (query: string) => { addEventListener: (type: 'change', listener: () => void, options?: { once?: boolean }) => void }
  document?: { documentElement: { style: { setProperty: (name: string, value: string) => void } } }
}

let installed = false

export function installPixelSnap(): void {
  const host = globalThis as SnapHost
  if (installed || !host.document || !host.matchMedia) return
  installed = true
  const apply = (): void => {
    const dpr = host.devicePixelRatio || 1
    for (const [name, value] of Object.entries(pixelSnapVars(dpr))) host.document?.documentElement.style.setProperty(name, value)
    host.matchMedia?.(`(resolution: ${dpr}dppx)`).addEventListener('change', apply, { once: true })
  }
  apply()
}

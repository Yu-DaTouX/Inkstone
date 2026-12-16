import { useEffect, useRef } from 'react'
import { holdOverlayBack } from './api/overlay-back'

export interface OverlayLayer {
  open: boolean
  close: () => void
}

// layers 从最上面一层排起：返回键先关第一个开着的
export function useOverlayBack(layers: OverlayLayer[]): void {
  const layersRef = useRef(layers)
  layersRef.current = layers
  const anyOpen = layers.some((layer) => layer.open)

  useEffect(() => {
    if (!anyOpen) return undefined
    return holdOverlayBack(window, () => {
      const current = layersRef.current
      const top = current.findIndex((layer) => layer.open)
      if (top >= 0) current[top].close()
      return current.some((layer, index) => index !== top && layer.open)
    })
  }, [anyOpen])
}

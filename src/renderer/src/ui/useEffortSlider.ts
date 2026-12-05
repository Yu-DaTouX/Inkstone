import { useEffect, useRef, useState } from 'react'
import { APPEARANCE_EVENT } from '../lib/appearance'
import { PulseField, resolveColor } from './pulse-field'

export interface EffortSliderProps {
  label: string
  title?: string
  levels: readonly string[]
  value: string
  labelOf: (level: string) => string
  describe?: (level: string) => string
  onChange: (level: string) => void
  disabled?: boolean
}

export function useEffortSlider({ levels, value, labelOf, describe, onChange, disabled }: EffortSliderProps, vertical = false) {
  const [preview, setPreview] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const current = preview ?? value
  const shown = hovered ?? current
  const index = Math.max(0, levels.indexOf(current))
  const last = Math.max(1, levels.length - 1)
  const trackRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const probeRef = useRef<HTMLSpanElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const fieldRef = useRef<PulseField | null>(null)
  const palette = levels.join('|')

  useEffect(() => {
    const canvas = canvasRef.current
    const host = trackRef.current
    const probe = probeRef.current
    if (!canvas || !host || !probe) return
    const engine = new PulseField(canvas, host, vertical)
    fieldRef.current = engine
    const paint = () => {
      const foreground = resolveColor(probe, 'var(--fg3)')
      const surface = resolveColor(probe, 'var(--surface)')
      engine.setColors({
        levels: palette.split('|').map(level => resolveColor(probe, `var(--think-${level}, var(--fg3))`)),
        off: foreground.map((channel, i) => channel + (surface[i] - channel) * 0.5) as [number, number, number],
        dark: document.documentElement.dataset.theme === 'dark'
      })
    }
    paint()
    const themes = new MutationObserver(paint)
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-dark', 'class'] })
    window.addEventListener(APPEARANCE_EVENT, paint)
    return () => {
      themes.disconnect()
      window.removeEventListener(APPEARANCE_EVENT, paint)
      engine.dispose()
      fieldRef.current = null
    }
  }, [palette, vertical])

  useEffect(() => {
    fieldRef.current?.setLevel(index, levels.length, !!disabled)
  }, [index, palette, vertical, levels.length, disabled])

  useEffect(() => {
    inputRef.current?.setAttribute('aria-valuetext', labelOf(current))
  }, [current, labelOf])

  return {
    current, shown, hovered, index, last, description: describe?.(shown) ?? '',
    trackRef, canvasRef, probeRef, inputRef, setHovered,
    previewIndex: (next: number | number[]) => setPreview(levels[next as number] ?? null),
    commitIndex(next: number | number[]) {
      setPreview(null)
      const level = levels[next as number]
      if (level && level !== value) onChange(level)
    },
    chooseLevel(level: string) {
      setHovered(null)
      if (level !== value) onChange(level)
    }
  }
}

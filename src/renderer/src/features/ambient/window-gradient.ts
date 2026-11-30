import { useSyncExternalStore } from 'react'
import { resolveWindowGradient, type WindowGradient } from '../../../../shared/appearance'
import { useStore } from '../../state/store'

export interface GradientPreset {
  id: string
  zh: string
  en: string
  value: Pick<WindowGradient, 'from' | 'to' | 'spread' | 'brightness'>
}

export const GRADIENT_PRESETS: readonly GradientPreset[] = [
  { id: 'marrs-klein', zh: '马尔斯绿 × 克莱因蓝', en: 'Marrs green × Klein blue', value: { from: '#008C8C', to: '#002FA7', spread: 1, brightness: 1.15 } },
  { id: 'dusk', zh: '暮色', en: 'Dusk', value: { from: '#E8703A', to: '#5B3FB5', spread: 1.1, brightness: 1.05 } },
  { id: 'aurora', zh: '极光', en: 'Aurora', value: { from: '#22B07D', to: '#3A4FC4', spread: 0.9, brightness: 1.1 } },
  { id: 'peach', zh: '蜜桃', en: 'Peach', value: { from: '#EE8A8A', to: '#F0B45A', spread: 1.2, brightness: 1.05 } },
  { id: 'ink', zh: '墨色', en: 'Ink', value: { from: '#3C4757', to: '#1C222D', spread: 1.3, brightness: 1 } }
]

export function matchPreset(value: WindowGradient): string | null {
  return GRADIENT_PRESETS.find((p) => p.value.from === value.from && p.value.to === value.to && p.value.spread === value.spread && p.value.brightness === value.brightness)?.id ?? null
}

let preview: Partial<WindowGradient> | null = null
const listeners = new Set<() => void>()

export function setGradientPreview(next: Partial<WindowGradient> | null): void {
  preview = next
  for (const listener of listeners) listener()
}

function subscribePreview(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function previewSnapshot(): Partial<WindowGradient> | null {
  return preview
}

export function useWindowGradient(): WindowGradient {
  const saved = useStore((s) => s.settings?.windowGradient)
  const draft = useSyncExternalStore(subscribePreview, previewSnapshot, previewSnapshot)
  const base = resolveWindowGradient(saved)
  return draft ? { ...base, ...draft } : base
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

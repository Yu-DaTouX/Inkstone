import { codexNumber } from './codex-provider'

export const badgeColors = ['default', 'blue', 'green', 'amber', 'red'] as const
export type BadgeColor = typeof badgeColors[number]
export interface CodexBadge { text: string; color: BadgeColor }
export type CodexBadges = Record<string, CodexBadge>

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function badgeText(value: string): string {
  // Preserve joiners and emoji tag sequences, but not direction overrides or standalone invisible marks.
  const clean = value.replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}\u00ad\u200b\u2060\ufeff]/gu, '').trim()
  let text = ''
  let count = 0
  for (const { segment } of segmenter.segment(clean)) {
    if (segment.length > 64) return ''
    if (!/[^\p{Cf}\p{M}]/u.test(segment)) continue
    text += segment
    if (++count === 2) break
  }
  return text.trim()
}

export function cleanCodexBadges(raw: unknown): CodexBadges | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const result: CodexBadges = {}
  for (const [id, value] of Object.entries(raw)) {
    if (!codexNumber(id) || typeof value?.text !== 'string' || !badgeColors.includes(value.color)) continue
    const text = badgeText(value.text)
    if (text || value.color !== 'default') result[id] = { text, color: value.color }
  }
  return Object.keys(result).length ? result : undefined
}

const fills = { default: 'fg', blue: 'accent', green: 'ok-t', amber: 'ask-t', red: 'fail-t' }

export function badgeStyle(color: BadgeColor = 'default'): { backgroundColor: string; color: string } {
  return { backgroundColor: `var(--${fills[color]})`, color: color === 'default' ? 'var(--bg)' : 'var(--on-accent)' }
}

import { STATUS_COPY, type StatusCopyGroup } from './status-copy-data'

export { STATUS_COPY, type StatusCopyGroup }

export type StatusCopyVars = Partial<Record<string, string | number | null | undefined>>

export const STATUS_COPY_ROTATE_MS = 3000
const RECENT = 3
const VAR_RE = /\{(\w+)\}/g

function varsOf(text: string): string[] {
  return [...text.matchAll(VAR_RE)].map((match) => match[1])
}

function filled(value: StatusCopyVars[string]): boolean {
  return value !== null && value !== undefined && String(value).trim() !== ''
}

export function copyEligible(group: StatusCopyGroup, index: number, vars: StatusCopyVars): boolean {
  const entry = STATUS_COPY[group][index]
  if (!entry) return false
  const names = varsOf(entry[0])
  // 重试分「立即重试」与「倒计时重试」两类，有倒计时时只用带 {s} 的条目，反之亦然
  if (group === 'retrying' && names.includes('s') !== filled(vars.s)) return false
  return names.every((name) => filled(vars[name]))
}

export function pickCopy(group: StatusCopyGroup, vars: StatusCopyVars, recent: readonly number[] = [], random: () => number = Math.random): number {
  const all = STATUS_COPY[group].map((_, index) => index).filter((index) => copyEligible(group, index, vars))
  if (!all.length) return 0
  const fresh = all.filter((index) => !recent.slice(-RECENT).includes(index))
  const pool = fresh.length ? fresh : all
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]
}

export function renderCopy(group: StatusCopyGroup, index: number, lang: 'zh' | 'en', vars: StatusCopyVars = {}): string {
  const entry = STATUS_COPY[group][index] ?? STATUS_COPY[group][0]
  return entry[lang === 'en' ? 1 : 0].replace(VAR_RE, (_, name: string) => (filled(vars[name]) ? String(vars[name]) : ''))
}

export function copyUsesClock(group: StatusCopyGroup, index: number): boolean {
  return varsOf(STATUS_COPY[group][index]?.[0] ?? '').includes('seconds')
}

export function clipVar(text: string, max = 24): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export function baseName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

export interface RotationState {
  key: string
  index: number
  recent: number[]
  since: number
  at: number
}

// 状态 key 变了立刻换组；同一状态每 STATUS_COPY_ROTATE_MS 换一条；当前条目的变量失效时也立即换
export function rotateCopy(previous: RotationState | null, input: { key: string; group: StatusCopyGroup; vars: StatusCopyVars; now: number; random?: () => number }): RotationState {
  const { key, group, vars, now, random } = input
  if (!previous || previous.key !== key) {
    const index = pickCopy(group, vars, [], random)
    return { key, index, recent: [index], since: now, at: now }
  }
  if (now - previous.at < STATUS_COPY_ROTATE_MS && copyEligible(group, previous.index, vars)) return previous
  const index = pickCopy(group, vars, previous.recent, random)
  return { key, index, recent: [...previous.recent, index].slice(-RECENT), since: previous.since, at: now }
}

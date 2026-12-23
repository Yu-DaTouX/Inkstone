import { useMemo } from 'react'
import { create } from 'zustand'
import { ANTIGRAVITY_PROVIDER } from '../../../../shared/antigravity'
import type { YearLetterResult } from '../../../../shared/year-recap'
import { useComposerModelAdapter } from '../../t3/adapters/composer-model'

export interface SavedLetter {
  text: string
  model: string
}

interface Choice {
  provider: string
  model: string
}

interface LetterState {
  year: number
  letter: SavedLetter | null
  writing: boolean
  error: string | null
  picked: Choice | null
  draft: string | null
}

const keyOf = (year: number): string => `yan.recap.letter.${year}`

function readLetter(year: number): SavedLetter | null {
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(year)) ?? 'null') as SavedLetter | null
    return typeof saved?.text === 'string' && typeof saved.model === 'string' ? saved : null
  } catch {
    return null
  }
}

function saveLetter(year: number, letter: SavedLetter): void {
  try {
    localStorage.setItem(keyOf(year), JSON.stringify(letter))
  } catch {
    // 存不下时只是下次打开要重写
  }
}

// 从信封拆开那刻就开始写，要跨过好几页，也不随节目关闭而丢，所以不放在某一页的组件里
export const useLetter = create<LetterState>(() => ({ year: 0, letter: null, writing: false, error: null, picked: null, draft: null }))

export function openLetter(year: number): void {
  if (useLetter.getState().year !== year) useLetter.setState({ year, letter: readLetter(year), writing: false, error: null, draft: null })
}

export async function writeLetter({ provider, model }: Choice, name: string, prompt: string): Promise<void> {
  const { year, writing } = useLetter.getState()
  if (writing) return
  useLetter.setState({ writing: true, error: null })
  const result = await window.yan.writeYearLetter({ model: `${provider}/${model}`, prompt })
    .catch((reason: unknown): YearLetterResult => ({ ok: false, error: reason instanceof Error ? reason.message : String(reason) }))
  if (!result.ok) {
    useLetter.setState({ writing: false, error: result.cancelled ? null : result.error })
    return
  }
  const letter = { text: result.text.trim(), model: name }
  saveLetter(year, letter)
  useLetter.setState({ writing: false, letter })
}

export function useLetterModel(preferred: readonly string[]) {
  const adapter = useComposerModelAdapter()
  const picked = useLetter((s) => s.picked)
  const { instanceEntries, modelOptionsByInstance: options } = adapter
  // Antigravity 走自己的命令行，一次性调用用不了
  const instances = useMemo(() => instanceEntries.filter((entry) => entry.instanceId !== ANTIGRAVITY_PROVIDER), [instanceEntries])
  const ready = (choice: Choice): boolean => instances.some((entry) => entry.instanceId === choice.provider) && !!options.get(choice.provider)?.some((option) => option.slug === choice.model)
  const usual = preferred.map((key): Choice => ({ provider: key.slice(0, key.indexOf('/')), model: key.slice(key.indexOf('/') + 1) }))
  const rest = instances.flatMap((entry) => (options.get(entry.instanceId) ?? []).slice(0, 1).map((option): Choice => ({ provider: entry.instanceId, model: option.slug })))
  const choice = [...(picked ? [picked] : []), ...usual, { provider: adapter.activeInstanceId, model: adapter.model }, ...rest].find(ready) ?? null
  const name = choice ? options.get(choice.provider)?.find((option) => option.slug === choice.model)?.name ?? choice.model : ''
  return { adapter, instances, choice, name }
}

export const suggestionInks = ['green', 'amber', 'blue', 'purple', 'pink'] as const
export type SuggestionInk = (typeof suggestionInks)[number]

export function normalizeSuggestionInk(value: unknown): SuggestionInk | undefined {
  return suggestionInks.find(color => color !== 'green' && color === value)
}

const SWEEP_MS = 400

/** 折行的句子接成一笔：每行按宽度占整句进度的一段。最宽的一行划 400ms，其余行同速，整句不超过 800ms */
export function inkSweep(widths: readonly number[]): { ms: number; parts: { from: number; span: number }[] } {
  const total = widths.reduce((sum, width) => sum + width, 0)
  let done = 0
  return {
    ms: total ? Math.round(SWEEP_MS * Math.min(2, total / Math.max(...widths))) : SWEEP_MS,
    parts: widths.map(width => {
      const from = done / total
      done += width
      return { from, span: width / total }
    })
  }
}

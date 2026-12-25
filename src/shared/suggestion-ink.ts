export const suggestionInks = ['green', 'amber', 'blue', 'purple', 'pink'] as const
export type SuggestionInk = (typeof suggestionInks)[number]

export function normalizeSuggestionInk(value: unknown): SuggestionInk | undefined {
  return suggestionInks.find(color => color !== 'green' && color === value)
}

type Pair<Value> = readonly [zh: Value, en: Value]

type NestedPairs<Text> = {
  [Key in keyof Text]: Text[Key] extends (...args: never[]) => unknown
    ? Pair<Text[Key]>
    : Text[Key] extends object ? NestedPairs<Text[Key]> : Pair<Text[Key]>
}

export function defineLabels<Text extends object>(
  entries: { [Key in keyof Text]: Pair<Text[Key]> }
): [Text, Text]
export function defineLabels<Text extends object>(entries: NestedPairs<Text>): [Text, Text]
export function defineLabels(entries: object): [object, object] {
  const at = (table: object, lang: 0 | 1): object => Object.fromEntries(
    Object.entries(table).map(([key, value]) => [key, Array.isArray(value) ? value[lang] : at(value, lang)])
  )
  return [at(entries, 0), at(entries, 1)]
}

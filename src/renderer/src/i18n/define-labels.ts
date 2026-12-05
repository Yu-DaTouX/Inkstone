export function defineLabels<Key extends string>(
  entries: Record<Key, readonly [zh: string, en: string]>
): [Record<Key, string>, Record<Key, string>] {
  const keys = Object.keys(entries) as Key[]
  const at = (index: 0 | 1) => Object.fromEntries(keys.map(key => [key, entries[key][index]])) as Record<Key, string>
  return [at(0), at(1)]
}

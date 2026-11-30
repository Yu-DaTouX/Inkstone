export const TOAST_TITLE_MAX = 36

export function toastHeadline(text: string, max = TOAST_TITLE_MAX): string {
  const line = text.split(/\r?\n/, 1)[0] ?? ''
  const flat = line.replace(/\s+/g, ' ').trim()
  if (!flat) return ''
  const sentence = (flat.match(/^[^。！？!?]*[。！？!?]/)?.[0] ?? flat.match(/^.*?\.(?=\s|$)/)?.[0] ?? flat).trim()
  return sentence.length <= max ? sentence : `${sentence.slice(0, max - 1).trimEnd()}…`
}

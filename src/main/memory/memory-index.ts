import type { MemoryItem } from '../../shared/project-memory'
import { redactSecretText } from '../../shared/redact-diagnostic'

const restricted = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{12,}|\bBearer\s+[\w./+=-]+|(?:password|passwd|api[_ -]?key|access[_ -]?token|secret|authorization|cookie|密码|密钥)\s*["']?\s*[:=：]\s*\S+|<\/?(?:external-content|subagent-notification|session-message|message-text|host-message|system-reminder|fork-directive|side-question|history-snapshot|user-messages|other-session-messages|current-files)\b|\bYAN_SECRET_|https?:\/\/[^\s/]+:[^\s/]+@)/i

export function usableText(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !restricted.test(value) && redactSecretText(value) === value
}

export function noteFields(input: Record<string, unknown>, maxText = 2000): Pick<MemoryItem, 'title' | 'text' | 'anchors'> {
  const { title, text, anchors = [] } = input
  if (!usableText(title) || title.length > 120 || !usableText(text) || text.length > maxText ||
    !Array.isArray(anchors) || anchors.length > 8 || anchors.some(a => !usableText(a) || a.length > 96)) {
    throw new Error('Invalid or sensitive memory. Use a short title, note and up to 8 specific identifiers.')
  }
  return { title: title.trim(), text: text.trim(), anchors: [...new Set(anchors.map(a => a.trim()))] }
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function grams(text: string): Set<string> {
  const parts = normalize(text).match(/[\p{Script=Han}]+|[\p{L}\p{N}_./-]+/gu) ?? []
  return new Set(parts.flatMap(p => /\p{Script=Han}/u.test(p) && p.length > 1 ? Array.from({ length: p.length - 1 }, (_, i) => p.slice(i, i + 2)) : [p]))
}

/** Catches the same lesson saved twice in slightly different words; distinct rules on one topic stay apart. */
export function similarText(a: string, b: string): boolean {
  const x = grams(a)
  const y = grams(b)
  if (!x.size || !y.size) return false
  let shared = 0
  for (const g of x) if (y.has(g)) shared++
  return shared / (x.size + y.size - shared) >= 0.6
}

function tokens(text: string): string[] {
  const parts = text.match(/[\p{Script=Han}]+|[\p{L}\p{N}_./-]+/gu) ?? []
  return [...new Set(parts.flatMap(p => /\p{Script=Han}/u.test(p) && p.length > 2
    ? Array.from({ length: p.length - 1 }, (_, i) => p.slice(i, i + 2)) : [p]))]
}

// A directory without a query lets a different model choose by meaning rather than guessing the original words.
export function searchMemory(items: (MemoryItem & { sourceProject?: string; sameWorkspace?: boolean })[], query: string, requested?: unknown) {
  const page = typeof requested === 'number' && Number.isSafeInteger(requested) && requested > 0 ? requested : 0
  const q = normalize(query.slice(0, 240))
  const terms = tokens(q)
  const docs = items.map(item => ({ item, name: normalize(item.title), keys: item.anchors.map(normalize), body: normalize(item.text) }))
  const weights = terms.map(term => Math.log(1 + docs.length / (1 + docs.filter(d => d.name.includes(term) || d.keys.some(k => k.includes(term)) || d.body.includes(term)).length)))
  const hits = docs.map(({ item, name, keys, body }) => {
    let score = 0
    if (q) {
      if (keys.includes(q) || name === q) score += 1000
      if (name.includes(q)) score += 25
      if (body.includes(q)) score += 5
      terms.forEach((t, i) => {
        score += weights[i] * (keys.includes(t) ? 12 : name.includes(t) ? 6 : keys.some(k => k.includes(t)) ? 3 : body.includes(t) ? 1 : 0)
      })
    }
    return { item, score }
  }).filter(h => !q || h.score > 0).sort((a, b) => b.score - a.score || Number(b.item.pinned) - Number(a.item.pinned) || b.item.updatedAt - a.item.updatedAt)
  const size = q ? 6 : 16
  const offset = page * size
  const card = ({ id, version, kind, title, anchors, updatedAt, pinned, scope, sourceProject, sameWorkspace }: typeof items[number]) =>
    ({ id, version, kind, title, anchors: anchors.slice(0, 4), updatedAt, pinned, scope, sourceProject, sameWorkspace })
  const fallback = q && !hits.length && !offset && items.length ? {
    hint: 'No literal match. This is a topic directory, NOT matches. Select by meaning, read to verify, or return no answer. For more, search without query and page forward.',
    directory: [...items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt).slice(0, 16).map(card)
  } : {}
  return {
    total: hits.length,
    nextPage: hits.length > offset + size ? page + 1 : null,
    items: hits.slice(offset, offset + size).map(h => card(h.item)),
    ...fallback
  }
}

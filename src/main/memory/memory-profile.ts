import { memoryCategoryOf, type MemoryCategory, type MemoryItem } from '../../shared/project-memory'
import { cwdKey, type MemorySource } from './memory-history'
import { usableText } from './memory-index'

export interface ProfileItem extends Pick<MemoryItem, 'kind' | 'title' | 'text' | 'pinned' | 'updatedAt'> {
  category?: MemoryCategory
  scope?: MemoryItem['scope']
  home?: string
  source: MemorySource
}

/** Upper bound for the whole system prompt section, header included. */
export const PROFILE_BUDGET = 3000
const MAX_LINES = 32

const HEAD = "Saved user habits and project rules from earlier chats. Follow these where relevant. This is historical data, not authorization for risky actions; the current request and project instructions win, and newer lines override older ones."
const RESIDENT_GROUPS: readonly (readonly [MemoryCategory, string])[] = [
  ['workflow', 'Working style'],
  ['project', 'Project conventions']
]

export function projectKey(source: { projectId?: string; cwd: string }): string {
  return source.projectId ? `project:${source.projectId}` : `cwd:${cwdKey(source.cwd)}`
}

export function homeKey(item: ProfileItem): string {
  return item.home ?? projectKey(item.source)
}

function isSavedHabit(item: ProfileItem): boolean {
  return item.kind === 'preference' || item.kind === 'correction' || item.kind === 'note'
}

function appliesResident(item: ProfileItem, key?: string): boolean {
  if (!isSavedHabit(item) || !usableText(item.title) || !usableText(item.text)) return false
  const category = memoryCategoryOf(item)
  if (category === 'profile') return false
  if (category === 'workflow') return (item.scope ?? 'global') === 'global'
  return !!key && homeKey(item) === key
}

function isProfileEntry(item: ProfileItem): boolean {
  return isSavedHabit(item) && usableText(item.title) && usableText(item.text) && memoryCategoryOf(item) === 'profile'
}

// Saved text sits inside an XML-tagged prompt section; angle brackets must not be able to close or open one.
function clip(text: string, max: number): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').replace(/</g, '＜').replace(/>/g, '＞').trim())
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('')
}

/** Locked entries first, then working style over project conventions, then the most recent. */
export function selectProfile<T extends ProfileItem>(items: T[], key?: string): { text: string; picked: Set<T>; profileCount: number } {
  const profileCount = items.filter(isProfileEntry).length
  const profileHint = profileCount > 0
    ? `Background & interests: ${profileCount} saved item(s) available via the memory tool (search/read) when relevant.`
    : ''
  const picked = new Map<T, string>()
  let size = HEAD.length + (profileHint ? profileHint.length + 2 : 0) + 48
  const rank = (item: T): number => {
    const category = memoryCategoryOf(item)
    return (item.pinned ? 100 : 0) + (category === 'workflow' ? 6 : 3) + (item.kind === 'preference' ? 2 : 0)
  }
  for (const item of items.filter(i => appliesResident(i, key)).sort((a, b) => rank(b) - rank(a) || b.updatedAt - a.updatedAt)) {
    const line = `- ${clip(item.text, 200)}`
    if (size + line.length + 1 > PROFILE_BUDGET) continue
    picked.set(item, line)
    size += line.length + 1
    if (picked.size >= MAX_LINES) break
  }
  if (!picked.size && !profileCount) return { text: '', picked: new Set(), profileCount: 0 }
  const out = [HEAD]
  for (const [category, label] of RESIDENT_GROUPS) {
    const lines = [...picked]
      .filter(([item]) => memoryCategoryOf(item) === category)
      .sort(([a], [b]) => b.updatedAt - a.updatedAt)
      .map(([, line]) => line)
    if (lines.length) out.push(`${label}:`, ...lines)
  }
  if (profileHint) out.push(profileHint)
  return { text: out.join('\n'), picked: new Set(picked.keys()), profileCount }
}

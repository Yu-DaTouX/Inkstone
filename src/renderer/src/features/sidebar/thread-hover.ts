import type { SidebarText } from './sidebar-text'

export interface ThreadHoverInput {
  cwd: string
  itemCount: number
  createdAt: string
  activityAt: number
}

export interface ThreadHoverDetail {
  facts: string[]
  cwd: string | null
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatTime(at: number, now: number, lang: string): string {
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
  const key = `${lang}:${sameYear ? 'y' : 'n'}`
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(lang, {
      ...(sameYear ? {} : { year: 'numeric' }),
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    })
    formatters.set(key, formatter)
  }
  return formatter.format(at)
}

export function threadHoverDetail(view: ThreadHoverInput, now: number, lang: string, text: SidebarText): ThreadHoverDetail {
  const facts: string[] = []
  if (view.itemCount > 0) facts.push(text.hoverMessages.replace('{n}', view.itemCount.toLocaleString(lang)))
  const created = Date.parse(view.createdAt)
  if (Number.isFinite(created)) facts.push(text.hoverCreated.replace('{time}', formatTime(created, now, lang)))
  if (Number.isFinite(view.activityAt) && (!Number.isFinite(created) || view.activityAt - created >= 60_000)) {
    facts.push(text.hoverUpdated.replace('{time}', formatTime(view.activityAt, now, lang)))
  }
  return { facts, cwd: view.cwd || null }
}

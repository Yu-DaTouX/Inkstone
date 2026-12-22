import { basename } from 'node:path'
import type { SessionSummary } from '../shared/ipc'
import { localDay } from '../shared/usage-stats'
import { ownMessages, type RecapMessage, type RecapQuote, type YearMaterial, type YearRecap } from '../shared/year-recap'
import { usableText } from './memory/memory-index'

export interface IndexedMaterial {
  quotes: RecapQuote[]
  moments: YearMaterial['moments']
  sessions: Array<{ id: number; from: number; messages: number }>
}

const QUOTE_LIMIT = 96
const QUOTE_MIN = 6
const QUOTE_MAX = 120
const PER_DAY = 3
const SESSION_LIMIT = 90
const PROJECT_LIMIT = 8
const TITLE_CHARS = 48
const MOMENT_CHARS = 64

const ATTACHMENTS = /\s*(?:（附件文件，可直接读取）|\(Attached files — read them as needed\))[\s\S]*$/
const NOISE = /```[\s\S]*?(?:```|$)|<[^>]{1,200}>|\bhttps?:\/\/\S+|(?:[a-z]:)?[\w.@~-]*[\\/][\w.@:~\\/-]{3,}/gi
const LOOKS_PASTED = /[{}[\]|=;$^]{2}|\b(?:Error|Exception|at line|undefined|null)\b|(?:\d+[.:]){3}/
const FEELING = /谢谢|感谢|辛苦|终于|太好|好看|漂亮|厉害|哈哈|喜欢|讨厌|可惜|奇怪|难看|舒服|开心|累|睡|晚安|早安|明天|周末|生日|新年|想象|希望|想要|梦|为什么|怎么会|居然|竟然|果然|算了|慢慢|加油|love|thank|finally|wow|nice|great|weird|wish|hope|sorry|tired|sleep|why/i

// 只留人说的话：去掉附件清单、代码、网址和路径；疑似含密钥的整句不要
export function spokenQuote(text: string): string | null {
  const said = text.replace(ATTACHMENTS, '').replace(NOISE, ' ').replace(/\s+/g, ' ').trim()
  return said && !/^[/<]/.test(said) && /\p{L}/u.test(said) && !LOOKS_PASTED.test(said) && usableText(said) ? said : null
}

function liveliness(text: string): number {
  const length = text.length
  const varied = new Set(text).size / length
  return (FEELING.test(text) ? 3 : 0) + (/[!！?？~～]/.test(text) ? 1 : 0) + (/我|\bI\b/.test(text) ? 1 : 0) + (length >= 12 && length <= 64 ? 1.5 : 0) + varied
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// 每月按多少分配名额，先挑有情绪、像在说话的句子，免得全被最忙的那几天占满
export function pickQuotes(messages: readonly RecapMessage[], limit = QUOTE_LIMIT): RecapQuote[] {
  const months = new Map<string, Array<RecapQuote & { day: string; score: number }>>()
  const seen = new Set<string>()
  for (const { at, text } of messages) {
    const said = spokenQuote(text)
    if (!said || said.length < QUOTE_MIN || said.length > QUOTE_MAX || seen.has(said)) continue
    seen.add(said)
    const day = localDay(at)
    const month = day.slice(0, 7)
    const list = months.get(month) ?? []
    months.set(month, list)
    list.push({ at, text: said, day, score: liveliness(said) })
  }
  const weight = (list: readonly unknown[]): number => Math.sqrt(list.length)
  const total = [...months.values()].reduce((sum, list) => sum + weight(list), 0)
  const picked: RecapQuote[] = []
  for (const list of months.values()) {
    let room = Math.max(1, Math.round((limit * weight(list)) / total))
    const perDay = new Map<string, number>()
    for (const { at, text, day } of list.sort((a, b) => b.score - a.score || a.at - b.at)) {
      if (!room) break
      const used = perDay.get(day) ?? 0
      if (used >= PER_DAY) continue
      perDay.set(day, used + 1)
      picked.push({ at, text })
      room--
    }
  }
  return picked.sort((a, b) => a.at - b.at)
}

function bestQuote(messages: readonly RecapMessage[]): RecapQuote | null {
  let best: { quote: RecapQuote; score: number } | null = null
  for (const { at, text } of messages) {
    const said = spokenQuote(text)
    if (!said) continue
    const score = liveliness(said) - (said.length > MOMENT_CHARS ? 2 : 0)
    if (!best || score > best.score) best = { quote: { at, text: clip(said, MOMENT_CHARS) }, score }
  }
  return best?.quote ?? null
}

export function indexMaterial(messages: readonly RecapMessage[], recap: YearRecap): IndexedMaterial {
  const own = ownMessages(messages)
  const sessions = new Map<number, IndexedMaterial['sessions'][number]>()
  for (const { at, session } of own) {
    const row = sessions.get(session)
    if (row) row.messages++
    else sessions.set(session, { id: session, from: at, messages: 1 })
  }
  const onDay = (date: string | undefined): RecapMessage[] => own.filter((message) => localDay(message.at) === date)
  const night = recap.latest
    ? onDay(recap.latest.date).filter(({ at }) => new Date(at).getHours() * 60 + new Date(at).getMinutes() <= recap.latest!.minutes).slice(-6)
    : []
  return {
    quotes: pickQuotes(own),
    moments: { first: bestQuote(own.slice(0, 1)) ?? bestQuote(onDay(recap.from)), busiest: bestQuote(onDay(recap.busiest?.date)), latest: bestQuote(night.slice(-1)) ?? bestQuote(night) },
    sessions: [...sessions.values()].sort((a, b) => a.from - b.from)
  }
}

type ListedSession = Pick<SessionSummary, 'path' | 'cwd' | 'title' | 'model' | 'projectId' | 'scope'>

export function joinMaterial(
  indexed: IndexedMaterial & { paths: Record<number, string> },
  listed: readonly ListedSession[],
  projects: ReadonlyArray<{ id: string; name: string }>
): YearMaterial {
  const byPath = new Map(listed.map((session) => [session.path, session]))
  const names = new Map(projects.map((project) => [project.id, project.name]))
  const totals = new Map<string, { name: string; sessions: number; messages: number }>()
  const models = new Map<string, number>()
  const sessions: YearMaterial['sessions'] = []
  for (const { id, from, messages } of indexed.sessions) {
    const session = byPath.get(indexed.paths[id])
    if (!session) continue
    const known = (session.projectId && names.get(session.projectId)) || (session.scope === 'global' ? '' : basename(session.cwd))
    const project = usableText(known) ? clip(known, TITLE_CHARS) : ''
    if (project) {
      const row = totals.get(project) ?? { name: project, sessions: 0, messages: 0 }
      totals.set(project, row)
      row.sessions++
      row.messages += messages
    }
    if (session.model) models.set(session.model, (models.get(session.model) ?? 0) + 1)
    const title = spokenQuote(session.title)
    if (title) sessions.push({ title: clip(title, TITLE_CHARS), project, date: localDay(from), messages })
  }
  const heaviest = new Set([...sessions].sort((a, b) => b.messages - a.messages).slice(0, SESSION_LIMIT))
  return {
    quotes: indexed.quotes,
    moments: indexed.moments,
    sessions: sessions.filter((session) => heaviest.has(session)),
    projects: [...totals.values()].sort((a, b) => b.messages - a.messages).slice(0, PROJECT_LIMIT),
    models: [...models].sort((a, b) => b[1] - a[1]).map(([key]) => key)
  }
}

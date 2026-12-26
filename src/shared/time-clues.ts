export type TimeClueBucket = 'today' | 'this-week' | 'next-week' | 'upcoming' | 'recent'

export interface IndexedClueMessage {
  path: string
  role: string
  at: number
  text: string
}

export interface TimeClueItem {
  id: string
  date: string
  bucket: TimeClueBucket
  matched: string
  excerpt: string
  path: string
  at: number
}

export interface DeferredTodoCandidate {
  id: string
  title: string
  excerpt: string
  path: string
  at: number
}

export interface RecurringTermCandidate {
  term: string
  occurrences: number
  sessions: number
  excerpt: string
  path: string
  at: number
}

export interface SessionCluesResult {
  clues: TimeClueItem[]
  todos: DeferredTodoCandidate[]
  terms: RecurringTermCandidate[]
}

const HYPOTHETICAL_RE = /(?:如果|假设|假如|或许|也许|万一|要是|不妨|可以考虑|if\s+we|maybe|perhaps|what\s+if|suppose|hypothetical)/i
const DEFERRED_TODO_RE = /(?:之后(?:再|要)?(?:做|处理|修|补|改|看|写|加|核对|验证)|改天(?:再)?(?:做|处理|修|补|看)|明天(?:再)?(?:做|处理|修|补|看)|下周(?:再)?(?:做|处理|修|补|看)|待会(?:儿)?(?:再)?(?:做|处理|看)|回头(?:再)?(?:做|处理|修|补|看)|记一下(?:后续|之后)|先记下|后续(?:要|需要|再)(?:做|处理|补|改|支持)|todo\s*[:：]|remind\s+me\s+to|later\s+(?:we\s+should|i\s+will|let'?s)|follow\s+up\s+on)/i

const ISO_DATE_RE = /\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/g
const CN_DATE_RE = /(?:(20\d{2})年)?(1[0-2]|0?[1-9])月(3[01]|[12]\d|0?[1-9])[日号]/g
const RELATIVE_CN_RE = /(今天|明天|后天|大后天|下周[一二三四五六日天]?)/g
const RELATIVE_EN_RE = /\b(today|tomorrow|next\s+week)\b/gi

const QUOTED_TERM_RE = /[「《]([^」》\r\n]{2,18})[」》]|`([A-Za-z][A-Za-z0-9._-]{2,22})`/g
const GENERIC_TERMS = new Set(['true', 'false', 'null', 'undefined', 'string', 'number', 'object', 'function', 'return', 'const', 'index', 'error', 'readme', 'json', 'yaml', 'http', 'https', 'localhost'])

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatLocalYmd(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function addDaysYmd(baseMs: number, deltaDays: number): string {
  const d = new Date(baseMs)
  d.setHours(12, 0, 0, 0)
  d.setDate(d.getDate() + deltaDays)
  return formatLocalYmd(d.getTime())
}

function validCalendarDate(year: number, month: number, day: number): string | null {
  const d = new Date(year, month - 1, day, 12, 0, 0, 0)
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null
  return `${year}-${pad2(month)}-${pad2(day)}`
}

function dayDiff(targetYmd: string, todayYmd: string): number {
  const a = Date.parse(`${targetYmd}T12:00:00Z`)
  const b = Date.parse(`${todayYmd}T12:00:00Z`)
  return Math.round((a - b) / 86_400_000)
}

// 没写年份时取离说话那天最近的一次：十二月说「1月5日」是下一年，一月说「12月28日」是上一年
function nearestCalendarDate(month: number, day: number, saidMs: number): string | null {
  const year = new Date(saidMs).getFullYear()
  const saidYmd = formatLocalYmd(saidMs)
  const distance = (ymd: string): number => Math.abs(dayDiff(ymd, saidYmd))
  return [year, year + 1, year - 1]
    .map((y) => validCalendarDate(y, month, day))
    .filter((ymd): ymd is string => !!ymd)
    .reduce<string | null>((best, ymd) => (best && distance(best) <= distance(ymd) ? best : ymd), null)
}

export function classifyTimeBucket(targetYmd: string, nowMs: number): TimeClueBucket | null {
  const todayYmd = formatLocalYmd(nowMs)
  const diff = dayDiff(targetYmd, todayYmd)
  if (diff < -14 || diff > 90) return null
  if (diff === 0) return 'today'
  if (diff < 0) return 'recent'
  const today = new Date(nowMs)
  const dow = (today.getDay() + 6) % 7 // Mon=0..Sun=6
  const daysLeftThisWeek = 6 - dow
  if (diff <= daysLeftThisWeek) return 'this-week'
  if (diff <= daysLeftThisWeek + 7) return 'next-week'
  return 'upcoming'
}

function cleanExcerpt(text: string, index: number, maxLen = 96): string {
  const compact = text.replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ').trim()
  if (compact.length <= maxLen) return compact
  const start = Math.max(0, Math.min(index - 24, compact.length - maxLen))
  const slice = compact.slice(start, start + maxLen).trim()
  return `${start > 0 ? '…' : ''}${slice}${start + maxLen < compact.length ? '…' : ''}`
}

const WEEKDAY_OFFSET: Record<string, number> = {
  '一': 0, '二': 1, '三': 2, '四': 3, '五': 4, '六': 5, '日': 6, '天': 6
}

export function extractTimeClues(messages: readonly IndexedClueMessage[], nowMs = Date.now(), limit = 40): TimeClueItem[] {
  const seen = new Set<string>()
  const out: TimeClueItem[] = []

  const pushClue = (msg: IndexedClueMessage, date: string, matched: string, matchIndex: number): void => {
    const bucket = classifyTimeBucket(date, nowMs)
    if (!bucket) return
    const key = `${date}\0${msg.path}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      id: `${date}:${out.length}:${msg.at}`,
      date,
      bucket,
      matched,
      excerpt: cleanExcerpt(msg.text, matchIndex),
      path: msg.path,
      at: msg.at
    })
  }

  for (const msg of messages) {
    if (!msg.text || msg.text.length < 2) continue
    const plain = msg.text.replace(/```[\s\S]*?```/g, ' ')
    const said = msg.at || nowMs

    ISO_DATE_RE.lastIndex = 0
    for (const match of plain.matchAll(ISO_DATE_RE)) {
      const ymd = validCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))
      if (ymd) pushClue(msg, ymd, match[0], match.index ?? 0)
    }

    CN_DATE_RE.lastIndex = 0
    for (const match of plain.matchAll(CN_DATE_RE)) {
      const month = Number(match[2])
      const day = Number(match[3])
      const ymd = match[1] ? validCalendarDate(Number(match[1]), month, day) : nearestCalendarDate(month, day, said)
      if (ymd) pushClue(msg, ymd, match[0], match.index ?? 0)
    }

    RELATIVE_CN_RE.lastIndex = 0
    for (const match of plain.matchAll(RELATIVE_CN_RE)) {
      const token = match[1]
      let ymd: string | null = null
      if (token === '今天') ymd = addDaysYmd(msg.at, 0)
      else if (token === '明天') ymd = addDaysYmd(msg.at, 1)
      else if (token === '后天') ymd = addDaysYmd(msg.at, 2)
      else if (token === '大后天') ymd = addDaysYmd(msg.at, 3)
      else if (token.startsWith('下周')) {
        const d = new Date(msg.at)
        const dow = (d.getDay() + 6) % 7
        const targetDow = WEEKDAY_OFFSET[token.slice(2)] ?? 0
        ymd = addDaysYmd(msg.at, 7 - dow + targetDow)
      }
      if (ymd) pushClue(msg, ymd, token, match.index ?? 0)
    }

    RELATIVE_EN_RE.lastIndex = 0
    for (const match of plain.matchAll(RELATIVE_EN_RE)) {
      const token = match[1].toLowerCase()
      const ymd = token === 'today' ? addDaysYmd(msg.at, 0) : token === 'tomorrow' ? addDaysYmd(msg.at, 1) : addDaysYmd(msg.at, 7)
      pushClue(msg, ymd, match[0], match.index ?? 0)
    }
  }

  const order: Record<TimeClueBucket, number> = { today: 0, 'this-week': 1, 'next-week': 2, upcoming: 3, recent: 4 }
  out.sort((a, b) => order[a.bucket] - order[b.bucket] || a.date.localeCompare(b.date) || b.at - a.at)
  return out.slice(0, limit)
}

/**
 * 克制式待办候选：仅认用户自己（role === 'user'）表达的明确延后意图，
 * 过滤模型建议与假设性讨论，每条带原话溯源，由用户确认后才转正。
 */
export function extractDeferredTodos(messages: readonly IndexedClueMessage[], limit = 20): DeferredTodoCandidate[] {
  const out: DeferredTodoCandidate[] = []
  const seen = new Set<string>()
  for (const msg of messages) {
    if (msg.role !== 'user' || !msg.text) continue
    const plain = msg.text.replace(/```[\s\S]*?```/g, ' ').trim()
    if (plain.length < 4 || plain.length > 1500) continue
    const sentences = plain.split(/[\r\n。！？!?；;]+/).map((s) => s.trim()).filter((s) => s.length >= 4)
    for (const sentence of sentences) {
      if (HYPOTHETICAL_RE.test(sentence)) continue
      if (!DEFERRED_TODO_RE.test(sentence)) continue
      const norm = sentence.toLowerCase().slice(0, 60)
      if (seen.has(norm)) continue
      seen.add(norm)
      out.push({
        id: `todo:${out.length}:${msg.at}`,
        title: sentence.slice(0, 42),
        excerpt: sentence.slice(0, 140),
        path: msg.path,
        at: msg.at
      })
      if (out.length >= limit) return out
    }
  }
  return out
}

/**
 * 轻量化“结晶”候选：从用户跨轮次/跨会话反复使用的专有称呼中提炼候选，
 * 附带出现次数与原话摘录，必须由用户确认才晋升为正式项目记忆。
 */
export function extractRecurringTerms(messages: readonly IndexedClueMessage[], limit = 12): RecurringTermCandidate[] {
  const stats = new Map<string, { term: string; count: number; paths: Set<string>; excerpt: string; path: string; at: number }>()
  for (const msg of messages) {
    if (msg.role !== 'user' || !msg.text) continue
    const plain = msg.text.replace(/```[\s\S]*?```/g, ' ')
    QUOTED_TERM_RE.lastIndex = 0
    for (const match of plain.matchAll(QUOTED_TERM_RE)) {
      const raw = (match[1] ?? match[2] ?? '').trim()
      if (raw.length < 2 || raw.length > 22) continue
      const key = raw.toLowerCase()
      if (GENERIC_TERMS.has(key)) continue
      const prev = stats.get(key)
      if (!prev) {
        stats.set(key, {
          term: raw,
          count: 1,
          paths: new Set([msg.path]),
          excerpt: cleanExcerpt(plain, match.index ?? 0, 110),
          path: msg.path,
          at: msg.at
        })
      } else {
        prev.count += 1
        prev.paths.add(msg.path)
        if (msg.at > prev.at) {
          prev.at = msg.at
          prev.path = msg.path
          prev.excerpt = cleanExcerpt(plain, match.index ?? 0, 110)
        }
      }
    }
  }
  return [...stats.values()]
    .filter((entry) => entry.count >= 2)
    .sort((a, b) => b.paths.size - a.paths.size || b.count - a.count || b.at - a.at)
    .slice(0, limit)
    .map((entry) => ({
      term: entry.term,
      occurrences: entry.count,
      sessions: entry.paths.size,
      excerpt: entry.excerpt,
      path: entry.path,
      at: entry.at
    }))
}

export function buildSessionClues(messages: readonly IndexedClueMessage[], nowMs = Date.now()): SessionCluesResult {
  return {
    clues: extractTimeClues(messages, nowMs),
    todos: extractDeferredTodos(messages),
    terms: extractRecurringTerms(messages)
  }
}

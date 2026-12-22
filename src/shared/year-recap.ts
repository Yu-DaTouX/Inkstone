import { localDay } from './usage-stats'

export interface RecapWord {
  text: string
  count: number
}

export interface YearRecap {
  year: number
  from: string
  to: string
  messages: number
  replies: number
  chars: number
  sessions: number
  activeDays: number
  longestStreak: number
  days: Array<{ date: string; count: number }>
  hours: number[]
  busiest: { date: string; count: number } | null
  latest: { date: string; minutes: number } | null
  /** 周日在前，与 Date#getDay 一致 */
  weekdays: number[]
  words: RecapWord[]
  phrases: RecapWord[]
  monthWords: Array<{ month: string; text: string; count: number }>
}

export interface RecapQuote {
  at: number
  text: string
}

/** 写信的素材：用户自己的话和各会话的信息，每个人都不一样 */
export interface YearMaterial {
  quotes: RecapQuote[]
  moments: { first: RecapQuote | null; busiest: RecapQuote | null; latest: RecapQuote | null }
  sessions: Array<{ title: string; project: string; date: string; messages: number }>
  projects: Array<{ name: string; sessions: number; messages: number }>
  /** `provider/model`，用得最多的在前 */
  models: string[]
}

export interface YearLetterRequest {
  model: string
  prompt: string
}

export type YearLetterResult = { ok: true; text: string; model: string } | { ok: false; cancelled?: boolean; error: string }

export interface RecapMessage {
  at: number
  session: number
  text: string
}

const WORD_LIMIT = 14
const PHRASE_LIMIT = 3
const MIN_REPEATS = 3
const PASTE_CHARS = 1000
const PHRASE_CHARS = 12
const REST_MS = 3 * 3600 * 1000
const NIGHT_END_HOUR = 10
const COMPOUND_CHARS = 5
const COMPOUND_SHARE = 0.5

const STOP = new Set(`
一下 一个 一些 一样 一点 一直 一起 一定 一次 一种 这个 这些 这样 这里 这种 这次 那个 那些 那样 那里 哪个 哪些 哪里 什么 怎么 怎样 为什么 为何 如何 多少
不要 不是 不会 不能 不用 不了 不行 不对 没有 没 有的 可以 可能 可否 能否 能不能 是不是 有没有 要不要 需要 应该 必须 还是 还有 还要 就是 就会 只是 只有 只要 但是 可是 不过 而且 然后 所以 因为 如果 虽然 或者 以及 并且 而是 于是 之后 之前 以后 以前 现在 目前 刚才 刚刚 已经 正在 马上 今天 昨天 明天 时候 直接 其实 其他 其它 另外 比如 例如 关于 对于 根据 按照 通过 进行 使用 觉得 感觉 知道 认为 看看 看到 看下 看一下 好像 似乎 有点 非常 特别 比较 更加 完全 全部 所有 每个 每次 各个 几个 两个 三个 自己 我们 你们 他们 它们 大家 你来 我来 东西 地方 起来 出来 进去 下来 上去 过来 回来 的话 来说 而已 一样的 同时 以上 以下 上面 下面 里面 外面 那么 这么 多么 怎么样 吧 吗 呢 啊 就 都 也 还 又 再 才 很 太 最 更 把 被 给 让 跟 和 与 或 在 从 到 对 向 往 比 用 以 于 为 是 有 要 会 能 可 该 得 地 的 了 着 过 我 你 他 她 它 这 那 哪 谁 几 个 些 点 下 上 里 中 来 去 看 说 做 想 不 没 别 请 帮 帮我 请你 麻烦
the and for are but not you all any can had her was one our out has him his how its may new now old see two way who did get let put say she too use with this that from have will your what when make like into time just know take them some could than then look only come over also back after work first well even want because these give most been were which their there would about other more very here should does doing done being please need still where while using used via per
`.trim().split(/\s+/))

const isStop = (word: string): boolean => STOP.has(word)
const isHan = (word: string): boolean => /^\p{Script=Han}+$/u.test(word)

function spokenText(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/<[^>]{1,200}>/g, ' ')
    .replace(/\bhttps?:\/\/\S+/gi, ' ')
    .replace(/[a-z0-9_.@:~-]*[\\/][a-z0-9_.@:~\\/-]+/gi, ' ')
}

function countInto(map: Map<string, number>, keys: Iterable<string>): void {
  for (const key of keys) map.set(key, (map.get(key) ?? 0) + 1)
}

function top(map: Map<string, number>, limit: number): RecapWord[] {
  return [...map]
    .filter(([, count]) => count >= MIN_REPEATS)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([text, count]) => ({ text, count }))
}

export function recapWords(texts: readonly string[]): RecapWord[] {
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
  const sentences = texts.map((text) => [...segmenter.segment(spokenText(text))].map((part) => (part.isWordLike ? part.segment.toLowerCase() : '')))
  const single = new Map<string, number>()
  const pairs = new Map<string, number>()
  const joinable = (a: string, b: string): boolean => isHan(a) && isHan(b) && !isStop(a) && !isStop(b) && a.length + b.length <= COMPOUND_CHARS
  for (const words of sentences) {
    countInto(single, new Set(words))
    countInto(pairs, new Set(words.flatMap((word, i) => (i && joinable(words[i - 1], word) ? [`${words[i - 1]} ${word}`] : []))))
  }
  // 系统词库不认识的词会被切开（子代理 → 子 / 代理），总是连着出现的两段合回一个词
  const compound = new Set([...pairs].filter(([pair, count]) => {
    const [a, b] = pair.split(' ')
    return count >= MIN_REPEATS && count >= COMPOUND_SHARE * Math.min(single.get(a) ?? 0, single.get(b) ?? 0)
  }).map(([pair]) => pair))
  const counts = new Map<string, number>()
  for (const words of sentences) {
    const seen = new Set<string>()
    for (let i = 0; i < words.length; i++) {
      const next = words[i + 1]
      if (next && compound.has(`${words[i]} ${next}`)) seen.add(words[i++] + next)
      else seen.add(words[i])
    }
    countInto(counts, [...seen].filter((word) => (isHan(word) ? word.length >= 2 : word.length >= 3 && /^[\p{L}'-]+$/u.test(word)) && !isStop(word)))
  }
  return top(counts, WORD_LIMIT)
}

export function recapPhrases(texts: readonly string[]): RecapWord[] {
  const counts = new Map<string, number>()
  for (const text of texts) {
    const phrase = text.replace(/[\s。．.!！?？,，~～…、]+$/u, '').trim()
    if (phrase.length >= 2 && phrase.length <= PHRASE_CHARS && !/^[/<]/.test(phrase) && /\p{L}/u.test(phrase)) countInto(counts, [phrase])
  }
  return top(counts, PHRASE_LIMIT)
}

// 每月挑一个当月特别多、别的月份没用过的词，而不是月月都是同一个
function wordsByMonth(messages: readonly RecapMessage[], overall: readonly RecapWord[]): YearRecap['monthWords'] {
  const months = new Map<string, string[]>()
  for (const { at, text } of messages) {
    const month = localDay(at).slice(0, 7)
    const texts = months.get(month) ?? []
    months.set(month, texts)
    texts.push(text)
  }
  const totals = new Map(overall.map((word) => [word.text, word.count]))
  const used = new Set<string>()
  return [...months].flatMap(([month, texts]) => {
    const special = recapWords(texts)
      .filter((word) => !used.has(word.text))
      .map((word) => ({ ...word, score: word.count / Math.sqrt((totals.get(word.text) ?? 0) + word.count) }))
      .sort((a, b) => b.score - a.score)[0]
    if (!special) return []
    used.add(special.text)
    return [{ month, text: special.text, count: special.count }]
  })
}

function nextDay(date: string): string {
  const d = new Date(`${date}T12:00:00`)
  d.setDate(d.getDate() + 1)
  return localDay(d.getTime())
}

// 只看凌晨时刻最大值的话，通宵的人永远是 05:59；发完后真的歇了才算收工
function latestNight(times: readonly number[]): YearRecap['latest'] {
  let latest: YearRecap['latest'] = null
  times.forEach((at, i) => {
    const time = new Date(at)
    if (time.getHours() >= NIGHT_END_HOUR || (i + 1 < times.length && times[i + 1] - at < REST_MS)) return
    // 早起后只聊了几句不算熬夜：往前三小时内也得一直在聊
    if (i === 0 || times[i - 1] < at - REST_MS) return
    const minutes = time.getHours() * 60 + time.getMinutes()
    if (!latest || minutes > latest.minutes) latest = { date: localDay(at), minutes }
  })
  return latest
}

// 分叉会话会原样带走历史消息，同一时刻的同一句只算一次
export function ownMessages(messages: readonly RecapMessage[]): RecapMessage[] {
  const seen = new Set<string>()
  return [...messages].sort((a, b) => a.at - b.at).filter(({ at, text }) => {
    const key = `${at}\u0000${text}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function buildYearRecap(input: { year: number; messages: readonly RecapMessage[]; replies: number }): YearRecap | null {
  const own = ownMessages(input.messages)
  if (!own.length) return null
  const perDay = new Map<string, number>()
  const hours = new Array<number>(24).fill(0)
  const weekdays = new Array<number>(7).fill(0)
  countInto(perDay, own.map((message) => localDay(message.at)))
  for (const message of own) {
    const time = new Date(message.at)
    hours[time.getHours()]++
    weekdays[time.getDay()]++
  }
  const from = localDay(own[0].at)
  const to = localDay(own[own.length - 1].at)
  const days: YearRecap['days'] = []
  for (let date = from; date <= to; date = nextDay(date)) days.push({ date, count: perDay.get(date) ?? 0 })
  let streak = 0
  let longestStreak = 0
  for (const day of days) {
    streak = day.count ? streak + 1 : 0
    longestStreak = Math.max(longestStreak, streak)
  }
  const spoken = own.filter((message) => message.text.length <= PASTE_CHARS)
  const typed = spoken.map((message) => message.text)
  const words = recapWords(typed)
  return {
    year: input.year,
    from,
    to,
    messages: own.length,
    replies: input.replies,
    chars: typed.reduce((sum, text) => sum + text.length, 0),
    sessions: new Set(own.map((message) => message.session)).size,
    activeDays: perDay.size,
    longestStreak,
    days,
    hours,
    busiest: days.reduce((best, day) => (day.count > best.count ? day : best)),
    latest: latestNight(own.map((message) => message.at)),
    weekdays,
    words,
    phrases: recapPhrases(typed),
    monthWords: wordsByMonth(spoken, words)
  }
}

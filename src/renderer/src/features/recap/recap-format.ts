import type { YearRecap } from '../../../../shared/year-recap'

const at = (date: string): Date => new Date(`${date}T12:00:00`)

export function dayName(date: string, lang: string): string {
  return at(date).toLocaleDateString(lang, { month: 'long', day: 'numeric' })
}

export function monthName(month: string, lang: string): string {
  return at(`${month}-01`).toLocaleDateString(lang, { month: 'short' })
}

const DAWN_MINUTES = 5 * 60

export function clock(minutes: number, lang: string): string {
  const time = `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`
  return lang === 'en-US' ? `${time} am` : `${minutes < DAWN_MINUTES ? '凌晨' : '早上'} ${time}`
}

export function roughNumber(value: number, lang: string): string {
  return value.toLocaleString(lang, { notation: 'compact', maximumFractionDigits: 1 })
}

export function peakHour(hours: readonly number[]): number {
  return hours.indexOf(Math.max(...hours))
}

export interface RecapMonth {
  month: string
  start: number
  count: number
}

export function recapMonths(days: YearRecap['days']): RecapMonth[] {
  const months: RecapMonth[] = []
  days.forEach((day, i) => {
    const month = day.date.slice(0, 7)
    if (months.at(-1)?.month !== month) months.push({ month, start: i, count: 0 })
    months[months.length - 1].count += day.count
  })
  return months
}

// 一月打开时，要回望的是刚过完的那一年
export function recapYear(now: Date): number {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear()
}

export function letterPrompt(recap: YearRecap, lang: string): string {
  const months = recapMonths(recap.days).map((m) => `${monthName(m.month, lang)} ${m.count}`)
  const words = recap.words.map((w) => `${w.text} ${w.count}`)
  const phrases = recap.phrases.map((p) => `${p.text} ${p.count}`)
  const ask = lang === 'en-US'
    ? [
        `Write me a letter for the end of ${recap.year}. The facts below are my year of working with an AI agent.`,
        'Address me as "you". About 120 words in two or three short paragraphs. Pick two or three details and say what they reveal about the year, rather than listing numbers. Be warm, restrained and specific, with a little humour. No clichés, no empty praise, and do not invent anything that is not in the facts. End with one line for next year.'
      ]
    : [
        `请为我写一段 ${recap.year} 年的年度寄语。下面是我这一年和 AI 智能体一起工作的记录。`,
        '用“你”称呼我，200 字左右，分两三个短段。挑两三处细节，写出它们透露了怎样的一年，不要逐条复述数字。语气温和、克制、具体，可以有一点幽默。不要套话和空泛的夸奖，不要编造记录里没有的事。最后一句留给明年。'
      ]
  const facts = lang === 'en-US'
    ? [
        `Period: ${dayName(recap.from, lang)} to ${dayName(recap.to, lang)}`,
        `Messages written: ${recap.messages}; conversations: ${recap.sessions}; active days: ${recap.activeDays}; longest streak: ${recap.longestStreak} days`,
        `Messages by month: ${months.join(', ')}`,
        recap.busiest && `Busiest day: ${dayName(recap.busiest.date, lang)}, ${recap.busiest.count} messages`,
        `Most active hour: ${peakHour(recap.hours)}:00`,
        recap.latest && `Latest night: ${dayName(recap.latest.date, lang)}, until ${clock(recap.latest.minutes, lang)}`,
        words.length > 0 && `Frequent words: ${words.join(', ')}`,
        phrases.length > 0 && `Frequent phrases: ${phrases.join(', ')}`
      ]
    : [
        `时间：${dayName(recap.from, lang)}至${dayName(recap.to, lang)}`,
        `写下 ${recap.messages} 句话，${recap.sessions} 场对话，活跃 ${recap.activeDays} 天，最长连续 ${recap.longestStreak} 天`,
        `每月句数：${months.join('、')}`,
        recap.busiest && `最忙的一天：${dayName(recap.busiest.date, lang)}，${recap.busiest.count} 句`,
        `话最多的时段：${peakHour(recap.hours)} 点`,
        recap.latest && `最晚的一次：${dayName(recap.latest.date, lang)}，聊到${clock(recap.latest.minutes, lang)}`,
        words.length > 0 && `常说的词：${words.join('、')}`,
        phrases.length > 0 && `常说的话：${phrases.join('、')}`
      ]
  return `${ask.join('\n\n')}\n\n${facts.filter(Boolean).join('\n')}`
}

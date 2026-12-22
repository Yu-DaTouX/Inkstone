import type { YearMaterial, YearRecap } from '../../../../shared/year-recap'
import type { RecapData } from './recap-data'
import { clock, dayName, monthName, peakHour, recapMonths } from './recap-format'

const LETTER_ZH = (year: number): string[] => [
  `请给我写一封 ${year} 年的年末来信。写信人是「砚」，我这一年每天都在用的 AI 助手；下面是它替我留下的记录：统计、一起做过的事、我说过的原话。`,
  '用“你”称呼我，350 到 500 字，分四到六个短段，最后一行署名“砚”。',
  '从原话里挑三四句，用「」原样引用，借它们写出我是怎样的人：脾气、执念、口头禅，以及这一年前后的变化。原话前面有日期，会话标题能帮你判断那时在做什么；拿不准的就不写，不要编造记录里没有的事。',
  '语气像老朋友，温和、克制、具体，可以打趣。不要套话和空泛的夸奖，不要罗列数字。',
  '除了信，再从会话标题和原话里挑出我们这一年最值得记的 7 件事，不够就少写。每件只写一件具体的事，发生在某一个月；同一类事挑最有代表性的那次，不要把几个月的事并成一条，几件事尽量分散在不同月份。标题要让人一眼想起那件事，写出当时的东西或场面，不用“推进、优化、打磨、完善”这类工作汇报的词。记录里看不出做成了的，就写成开始做或问起，不要说已经完成。',
  `最后写 4 句给 ${year + 1} 年的祝福，要和我这一年有关，像朋友说的话。严格按下面的格式输出，标签照抄：`,
  '<letter>信的正文</letter>',
  '<deeds>每行一件，按重要程度排：一个月份，如 9月 | 14 字以内的标题 | 40 字以内的一句话</deeds>',
  '<wishes>每行一句，22 字以内</wishes>'
]
const LETTER_EN = (year: number): string[] => [
  `Write me a letter for the end of ${year}. The writer is Inkstone, the AI assistant I used every day this year; below is what it kept: figures, what we worked on, and things I said.`,
  'Address me as "you", 220 to 320 words in four to six short paragraphs, signed "Inkstone" on the last line.',
  'Quote three or four of my lines exactly and use them to show what I am like: my temper, my obsessions, my habits of speech, and how I changed over the year. Lines carry dates, and chat titles hint at what was going on; if you are unsure, leave it out, and never invent anything that is not recorded.',
  'Sound like an old friend: warm, restrained, specific, a little teasing. No clichés, no empty praise, no lists of figures.',
  'Besides the letter, pick the 7 moments of our year most worth remembering from the chat titles and quotes, or fewer if there are not enough. Each is one specific thing that happened in one month; for similar things pick the most telling occasion, never merge several months into one line, and spread them across different months where you can. A title should bring the moment back at a glance by naming the actual thing or scene, with no status-report verbs such as advance, optimize, refine or improve. If the record does not show that something was finished, say it was started or asked about, not done.',
  `Finally, write 4 wishes for ${year + 1} that relate to my year and sound like a friend. Use exactly this format, tags included:`,
  '<letter>body of the letter</letter>',
  '<deeds>one per line, most important first: a single month, e.g. September | title of at most 7 words | one sentence of at most 22 words</deeds>',
  '<wishes>one per line, at most 12 words each</wishes>'
]

function figures(recap: YearRecap, lang: string): Array<string | false | null> {
  const en = lang === 'en-US'
  const often = new Map(recap.monthWords.map((word) => [word.month, word.text]))
  const months = recapMonths(recap.days).map((m) => `${monthName(m.month, lang)} ${m.count}${often.has(m.month) ? `（${often.get(m.month)}）` : ''}`)
  const words = recap.words.map((w) => `${w.text} ${w.count}`)
  const phrases = recap.phrases.map((p) => `${p.text} ${p.count}`)
  return en
    ? [
        `Period: ${dayName(recap.from, lang)} to ${dayName(recap.to, lang)}`,
        `Messages written: ${recap.messages}; conversations: ${recap.sessions}; active days: ${recap.activeDays}; longest streak: ${recap.longestStreak} days`,
        `Messages by month (typical word): ${months.join(', ')}`,
        recap.busiest && `Busiest day: ${dayName(recap.busiest.date, lang)}, ${recap.busiest.count} messages`,
        `Most active hour: ${peakHour(recap.hours)}:00`,
        recap.latest && `Latest night: ${dayName(recap.latest.date, lang)}, until ${clock(recap.latest.minutes, lang)}`,
        words.length > 0 && `Frequent words: ${words.join(', ')}`,
        phrases.length > 0 && `Frequent phrases: ${phrases.join(', ')}`
      ]
    : [
        `时间：${dayName(recap.from, lang)}至${dayName(recap.to, lang)}`,
        `写下 ${recap.messages} 句话，${recap.sessions} 场对话，活跃 ${recap.activeDays} 天，最长连续 ${recap.longestStreak} 天`,
        `每月句数（当月常说）：${months.join('、')}`,
        recap.busiest && `最忙的一天：${dayName(recap.busiest.date, lang)}，${recap.busiest.count} 句`,
        `话最多的时段：${peakHour(recap.hours)} 点`,
        recap.latest && `最晚的一次：${dayName(recap.latest.date, lang)}，聊到${clock(recap.latest.minutes, lang)}`,
        words.length > 0 && `常说的词：${words.join('、')}`,
        phrases.length > 0 && `常说的话：${phrases.join('、')}`
      ]
}

const shortDay = (at: number): string => {
  const day = new Date(at)
  return `${day.getMonth() + 1}/${day.getDate()} ${day.getHours()}:${String(day.getMinutes()).padStart(2, '0')}`
}

export function letterPrompt({ recap, material, memory }: RecapData, lang: string): string {
  const en = lang === 'en-US'
  const moments = [
    [en ? 'First thing said' : '第一句话', material.moments.first],
    [en ? 'On the busiest day' : '最忙那天说过', material.moments.busiest],
    [en ? 'On the latest night' : '最晚那次说过', material.moments.latest]
  ] as const
  const part = (title: string, lines: ReadonlyArray<string | false | null>): string => {
    const kept = lines.filter(Boolean)
    return kept.length ? `【${title}】\n${kept.join('\n')}` : ''
  }
  return [
    (en ? LETTER_EN : LETTER_ZH)(recap.year).join('\n'),
    part(en ? 'Figures' : '统计', figures(recap, lang)),
    part(en ? 'Moments' : '几个时刻', moments.map(([label, quote]) => quote && `${label}（${shortDay(quote.at)}）：${quote.text}`)),
    part(en ? 'What I asked you to remember' : '我让你记住的', memory.map((item) => `- ${item}`)),
    part(en ? 'What we worked on (start date, title, project, messages)' : '一起做过的事（开始日期、标题、项目、句数）', material.sessions.map((s) => `${s.date.slice(5)} ${s.title}${s.project ? ` · ${s.project}` : ''} · ${s.messages}`)),
    part(en ? 'Things I said' : '我说过的话', material.quotes.map((quote) => `${shortDay(quote.at)} ${quote.text}`))
  ].filter(Boolean).join('\n\n')
}

export interface Deed {
  when: string
  title: string
  note: string
}

const linesOf = (text: string): string[] => text.split('\n').map((line) => line.replace(/^\s*(?:[-*•·]|\d{1,2}[.、)])\s*/, '').trim()).filter(Boolean)

/** 模型没按格式写时，整段都当信 */
export function splitLetter(text: string): { letter: string; deeds: Deed[]; wishes: string[] } {
  const part = (tag: string): string => text.match(new RegExp(`<${tag}>([\\s\\S]*?)(?:</${tag}>|(?=<(?:letter|deeds|wishes)>)|$)`, 'i'))?.[1].trim() ?? ''
  const deeds = linesOf(part('deeds')).map((line) => line.split(/\s*[|｜]\s*/).filter(Boolean)).filter((cells) => cells.length >= 2)
    .map((cells): Deed => (cells.length > 2 ? { when: cells[0], title: cells[1], note: cells.slice(2).join(' ') } : { when: '', title: cells[0], note: cells[1] }))
  const loose = text.replace(/<(deeds|wishes)>[\s\S]*?(?:<\/\1>|$)/gi, '').replace(/<\/?letter>/gi, '').trim()
  return { letter: part('letter') || loose, deeds, wishes: linesOf(part('wishes')).slice(0, 5) }
}

const DEED_LIMIT = 7

/** 没有模型写的大事时，用聊得最久的几场会话顶上 */
export function deedsOf(written: readonly Deed[], material: YearMaterial, lang: string, countText: string): Deed[] {
  if (written.length) return written.slice(0, DEED_LIMIT)
  return [...material.sessions].sort((a, b) => b.messages - a.messages).slice(0, DEED_LIMIT).map((session) => ({
    when: monthName(session.date.slice(0, 7), lang),
    title: session.title,
    note: [session.project, countText.replace('{n}', session.messages.toLocaleString(lang))].filter(Boolean).join(' · ')
  }))
}

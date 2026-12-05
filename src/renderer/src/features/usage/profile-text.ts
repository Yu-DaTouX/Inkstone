import { defineLabels } from '../../i18n/define-labels'
export type ProfileText = typeof zh

const [zh, en] = defineLabels({
  identity: ['身份', 'Identity'],
  localUser: ['本机', 'This computer'],
  systemUser: ['系统账户', 'System account'],
  github: ['GitHub', 'GitHub'],
  githubOff: ['未连接 GitHub', 'GitHub not connected'],
  accounts: ['模型账号', 'Model accounts'],
  accountsNone: ['还没有登录模型账号', 'No model accounts signed in'],
  subscription: ['订阅', 'Subscription'],
  apiKey: ['API Key', 'API key'],
  favoriteModel: ['最常用 {name}', 'Mostly {name}'],
  overview: ['概览', 'Overview'],
  totalTokens: ['Token 总量', 'Total tokens'],
  mainSessions: ['主会话', 'Main sessions'],
  subagents: ['子 Agent', 'Subagents'],
  trendMetric: ['趋势指标', 'Trend metric'],
  dailyTokens: ['每日 Token', 'Daily tokens'],
  dailyCost: ['每日费用', 'Daily cost'],
  streak: ['连续活跃', 'Streak'],
  streakDays: ['{n} 天', '{n} d'],
  streakLongest: ['最长 {n} 天', 'Best {n} d'],
  activity: ['近一年活跃', 'Activity in the past year'],
  activitySummary: ['{days} 天有记录 · 最长连续 {longest} 天', '{days} active days · longest streak {longest} d'],
  activityLess: ['少', 'Less'],
  activityMore: ['多', 'More'],
  activityNone: ['近一年还没有用量记录。', 'No usage recorded in the past year.'],
  hours: ['活跃时段', 'Active hours'],
  hoursNone: ['这段时间还没有消息。', 'No messages in this range yet.'],
  hoursPeak: ['高峰 {hour}', 'Peak {hour}'],
  hoursTitle: ['{hour} · {n} 条消息', '{hour} · {n} messages'],
  periodNight: ['深夜', 'Late night'],
  periodMorning: ['上午', 'Morning'],
  periodAfternoon: ['下午', 'Afternoon'],
  periodEvening: ['晚上', 'Evening'],
  periodShare: ['{period}占 {share}', '{period} {share}'],
  byProvider: ['按供应商', 'By provider'],
  other: ['其他', 'Other'],
  cellTitle: ['{date} · {tokens} Token', '{date} · {tokens} tokens'],
  cellEmpty: ['{date} · 无记录', '{date} · No usage'],
  weekdays: ['周一,,周三,,周五,,', 'Mon,,Wed,,Fri,,'],
  months: ['1月,2月,3月,4月,5月,6月,7月,8月,9月,10月,11月,12月', 'Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec']
})

export function profileText(lang: string): ProfileText {
  return lang === 'en-US' ? en : zh
}

export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match))
}

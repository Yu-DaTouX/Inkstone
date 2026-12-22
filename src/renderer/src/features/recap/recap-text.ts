import { defineLabels } from '../../i18n/define-labels'

export type RecapText = typeof zh

const [zh, en] = defineLabels({
  open: ['年度', 'Year'],
  title: ['{year} 年度回望', '{year} in review'],
  close: ['关闭', 'Close'],
  page: ['第 {n} 页，共 {total} 页', 'Page {n} of {total}'],
  loading: ['研墨中', 'Grinding ink'],
  empty: ['这一年还没有对话', 'No conversations this year'],
  failed: ['没能读出这一年', 'Could not read this year'],
  first: ['{date}，写下第一句话', 'The first line was written on {date}'],
  messages: ['句话，写在 {days} 天里', 'messages across {days} days'],
  totals: ['{sessions} 场对话 · {chars}字 · 最长连着 {streak} 天', '{sessions} conversations · {chars} characters · {streak} days in a row'],
  busiest: ['{date}最忙，写了 {n} 句', 'Busiest on {date}, with {n} messages'],
  peak: ['{hour} 点，话最多', 'Most talkative at {hour}:00'],
  latest: ['{date}，聊到{time} 才停', 'On {date}, you stayed until {time}'],
  phrases: ['常挂嘴边', 'Said most often'],
  quote: ['「{text}」{n} 次', '“{text}” {n} times'],
  times: ['{n} 次', '{n} times'],
  model: ['写寄语的模型', 'Model for the letter'],
  prompt: ['提示词', 'Prompt'],
  sent: ['只发送上面这段文字', 'Only the text above is sent'],
  write: ['落笔', 'Write'],
  rewrite: ['重写', 'Rewrite'],
  writing: ['正在落笔', 'Writing'],
  cancel: ['停笔', 'Stop'],
  noModel: ['还没有可用的模型', 'No model available'],
  letterFailed: ['没能写成寄语', 'Could not write the letter'],
  show: ['显示', 'Show'],
  partTotals: ['总览', 'Overview'],
  partDays: ['每一天', 'Every day'],
  partHours: ['时段', 'Hours'],
  partWords: ['常说的词', 'Words'],
  partLetter: ['寄语', 'Letter'],
  copy: ['复制图片', 'Copy image'],
  save: ['保存图片', 'Save image'],
  copied: ['已复制图片', 'Image copied'],
  saved: ['已保存图片', 'Image saved'],
  inviteTo: ['致 {year} 的你', 'To you, in {year}'],
  inviteOpen: ['拆开', 'Open'],
  inviteCard: ['这一年，你写下 {n} 句话', 'This year you wrote {n} messages'],
  inviteLater: ['随时在个人主页的「年度」里看', 'Find it any time under Year on your profile'],
  imageFailed: ['没能生成图片', 'Could not make the image']
})

export function recapText(lang: string): RecapText {
  return lang === 'en-US' ? en : zh
}

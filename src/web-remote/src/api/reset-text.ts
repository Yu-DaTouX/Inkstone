/** 额度几时重置：今天只说钟点，六天内说周几，再远说日期。和安卓端 resetText 一致 */
export function resetText(at: number, now = Date.now()): string {
  const date = new Date(at)
  const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  if (date.toDateString() === new Date(now).toDateString()) return clock
  if (at - now < 6 * 86_400_000) return `周${'日一二三四五六'[date.getDay()]} ${clock}`
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

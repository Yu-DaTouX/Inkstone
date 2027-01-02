/** 派给子代理的附图说明：编号沿用主会话的「图1、图2」，子代理和界面都按它对号 */
const LEGEND = /(?:^|\n)\n?(?:（随附 \d+ 张图，按顺序：([^\n]+)）|\(\d+ images? attached, in order: ([^\n]+)\))(?=\n|$)/

function legendLabel(label: string): string {
  return label.replace(/[\s、,，（）()]+/g, ' ').trim()
}

export function withSubagentImageLegend(text: string, labels: readonly string[]): string {
  if (!labels.length) return text
  const names = labels.map(legendLabel)
  const legend = /\p{Script=Han}/u.test(text)
    ? `（随附 ${names.length} 张图，按顺序：${names.join('、')}）`
    : `(${names.length} ${names.length === 1 ? 'image' : 'images'} attached, in order: ${names.join(', ')})`
  return `${text}\n\n${legend}`
}

/** 张数对不上时当普通文字留着：那是别人写的同款句子 */
export function splitSubagentImageLegend(text: string, count: number): { text: string; labels: string[] } {
  const match = count ? LEGEND.exec(text) : null
  const labels = match ? (match[1] ? match[1].split('、') : match[2].split(', ')) : []
  if (!match || labels.length !== count) return { text, labels: [] }
  return { text: (text.slice(0, match.index) + text.slice(match.index + match[0].length)).trim(), labels }
}

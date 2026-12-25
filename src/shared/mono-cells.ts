// 等宽文字图按「中文占两格」来画，但中文字体的实际宽度不是英文的两倍，
// 切成段后由界面把宽字符钉成两格，边框才对得齐。
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u
// 箭头、勾选框一类符号常落到后备字体，宽度不是整格；框线字符由等宽字体自带，不用管
const SYMBOL = /[\u2190-\u24ff\u25a0-\u2bff]/

export interface MonoRun {
  text: string
  wide: boolean
  /** 占一格、但要由界面钉住宽度的符号 */
  symbol?: boolean
}

export function monoRuns(text: string): MonoRun[] {
  const runs: MonoRun[] = []
  for (const char of text) {
    const wide = WIDE.test(char)
    const symbol = !wide && SYMBOL.test(char)
    const last = runs.at(-1)
    if (!wide && !symbol && last && !last.wide && !last.symbol) last.text += char
    else runs.push({ text: char, wide, ...(symbol ? { symbol } : {}) })
  }
  return runs
}

const BOX_OPEN = '┌┐┬╭╮┏┓┳╔╗╦'
const BOX_CLOSE = '└┘┴╰╯┗┛┻╚╝╩'
const BOX_SIDE = '│├┤┼┃┣┫╋║╠╣╬'
// 竖线数和上方的框对不上时，只认离得很近的那条
const NEAR = 2
const FAR = 6

/** 模型常把中文的宽度数错一两格。以上方的框角为准把竖线推回原列，只增减它前面的空格或横线 */
export function alignBoxes(text: string): string {
  let columns: number[] = []
  return text.split('\n').map((line) => {
    const chars = [...line]
    const sides = chars.filter((char) => BOX_SIDE.includes(char) || BOX_CLOSE.includes(char)).length
    const inOrder = sides === columns.length
    const opened: number[] = []
    const closed: number[] = []
    const out: string[] = []
    let at = 0
    let seen = 0
    let cellStart = 0
    for (const char of chars) {
      if (BOX_OPEN.includes(char)) opened.push(at)
      else if (BOX_SIDE.includes(char) || BOX_CLOSE.includes(char)) {
        const column = inOrder ? columns[seen] : columns.reduce((best, c) => Math.abs(c - at) < Math.abs(best - at) ? c : best, Infinity)
        seen++
        if (Math.abs(column - at) <= (inOrder ? FAR : NEAR)) {
          const fill = out.at(-1) ?? ' '
          for (; at < column; at++) out.push(/[─━═]/.test(fill) ? fill : ' ')
          for (; at > column && /[ ─━═]/.test(out.at(-1) ?? ''); at--) out.pop()
          // 文字紧贴边框时，从同一格里最近的一段连续空白借
          for (let i = out.length - 1; at > column && i > cellStart; i--) {
            if (out[i] === ' ' && out[i - 1] === ' ') { out.splice(i, 1); at-- }
          }
        }
        if (BOX_CLOSE.includes(char)) closed.push(at)
      }
      out.push(char)
      if (BOX_OPEN.includes(char) || BOX_SIDE.includes(char) || BOX_CLOSE.includes(char)) cellStart = out.length
      at += WIDE.test(char) ? 2 : 1
    }
    columns = [...new Set([...columns.filter((c) => !closed.includes(c)), ...opened])].sort((a, b) => a - b)
    return out.join('')
  }).join('\n')
}

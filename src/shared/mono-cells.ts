// 等宽文字图按「中文占两格」来画，但中文字体的实际宽度不是英文的两倍，
// 切成段后由界面把宽字符钉成两格，边框才对得齐。
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u

export interface MonoRun {
  text: string
  wide: boolean
}

export function monoRuns(text: string): MonoRun[] {
  const runs: MonoRun[] = []
  for (const char of text) {
    const wide = WIDE.test(char)
    const last = runs.at(-1)
    if (!wide && last && !last.wide) last.text += char
    else runs.push({ text: char, wide })
  }
  return runs
}

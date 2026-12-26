const NO_OUTPUT_WORDS = '(?:no output|nothing to report|无输出|無輸出|没有输出|沒有輸出|无内容|出力なし)'
const NO_OUTPUT_BARE = new RegExp(`^[\\s"'\`*_“”「」『』]*${NO_OUTPUT_WORDS}[\\s"'\`*_“”「」『』。.]*$`, 'iu')
const NO_OUTPUT_BRACKET_STRAY = new RegExp(
  `^[\\s"'\`*_“”「」『』]*[(（]\\s*${NO_OUTPUT_WORDS}[^()（）\\n]{0,16}[)）][\\s"'\`*_“”「」『』。.]*$`,
  'iu'
)
const EXPLAINED_NO_OUTPUT = /\(\s*no output\s+(?:from|for|in|on|of|when|yet)\b/i

const MIN_DUP_CHARS = 12
export const DUPLICATE_REPLY_WINDOW_MS = 10 * 60_000

/**
 * 识别后台/定时/自动续跑任务中模型输出的静默哨兵（多语言宽容匹配），
 * 避免模型把 `(no output)` 译成 `（无输出）` 或加粗加引号后作为普通气泡展示。
 * 只认整条就是哨兵的回复：命中的消息会整条隐藏，「lint 通过（无输出）」这样带内容的必须留着。
 */
export function isNoOutputReply(text: string | null | undefined): boolean {
  if (!text) return false
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 240) return false
  if (EXPLAINED_NO_OUTPUT.test(trimmed)) return false
  return NO_OUTPUT_BARE.test(trimmed) || NO_OUTPUT_BRACKET_STRAY.test(trimmed)
}

// 数字两侧的标点有含义（1.5 和 15、-3 和 3），留着
function normalizeForDup(text: string): string {
  return text.toLowerCase().replace(/(?<!\d)[^\p{L}\p{N}]+(?!\d)|\s+/gu, '')
}

/**
 * 相邻助手回复是否为原样复述（如自动续跑后换了标点重发同一答案）。
 * 只认去掉标点空白后完全相同：差一个「不」字或一个数字就是更正，隐藏了用户会只看到错的那条。
 * 归一化后不足 12 字（“好的”）或相隔超过 10 分钟不算。
 */
export function isRepeatedReply(
  earlier: string | null | undefined,
  later: string | null | undefined,
  deltaMs?: number
): boolean {
  if (!earlier || !later) return false
  if (deltaMs !== undefined && Number.isFinite(deltaMs) && Math.abs(deltaMs) > DUPLICATE_REPLY_WINDOW_MS) {
    return false
  }
  const a = normalizeForDup(earlier)
  return a.length >= MIN_DUP_CHARS && a === normalizeForDup(later)
}

const NO_OUTPUT_WORDS = '(?:no output|nothing to report|无输出|無輸出|没有输出|沒有輸出|无内容|出力なし)'
const NO_OUTPUT_BARE = new RegExp(`^[\\s"'\`*_“”「」『』]*${NO_OUTPUT_WORDS}[\\s"'\`*_“”「」『』。.]*$`, 'iu')
const NO_OUTPUT_TAIL = new RegExp(`[(（]\\s*${NO_OUTPUT_WORDS}\\s*[)）][\\s"'\`*_“”「」『』。.]*$`, 'iu')
const NO_OUTPUT_BRACKET_STRAY = new RegExp(
  `^[\\s"'\`*_“”「」『』]*[(（]\\s*${NO_OUTPUT_WORDS}[^()（）\\n]{0,16}[)）][\\s"'\`*_“”「」『』。.]*$`,
  'iu'
)
const EXPLAINED_NO_OUTPUT = /\(\s*no output\s+(?:from|for|in|on|of|when|yet)\b/i

const MIN_DUP_CHARS = 12
const DUP_OVERLAP_RATIO = 0.7
export const DUPLICATE_REPLY_WINDOW_MS = 10 * 60_000

/**
 * 识别后台/定时/自动续跑任务中模型输出的静默哨兵（多语言宽容匹配），
 * 避免模型把 `(no output)` 译成 `（无输出）` 或加粗加引号后作为普通气泡展示。
 */
export function isNoOutputReply(text: string | null | undefined): boolean {
  if (!text) return false
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 240) return false
  if (EXPLAINED_NO_OUTPUT.test(trimmed)) return false
  return NO_OUTPUT_BARE.test(trimmed) || NO_OUTPUT_TAIL.test(trimmed) || NO_OUTPUT_BRACKET_STRAY.test(trimmed)
}

function normalizeForDup(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function charBigrams(normalized: string): Map<string, number> {
  const out = new Map<string, number>()
  const chars = Array.from(normalized)
  for (let i = 0; i < chars.length - 1; i += 1) {
    const gram = chars[i] + chars[i + 1]
    out.set(gram, (out.get(gram) ?? 0) + 1)
  }
  return out
}

/**
 * 判断两条相邻助手回复是否为近重复复述（如自动续跑后换了标点重发同一答案）：
 * - 归一化后不足 12 字不判重（短回复如“好的”允许重复）
 * - 超过 10 分钟时间窗不判重
 * - 后一条的字符 bigram 有 ≥ 70% 已在前一条出现，且新增长度不超过前一条 25%
 */
export function isNearDuplicateReply(
  earlier: string | null | undefined,
  later: string | null | undefined,
  deltaMs?: number
): boolean {
  if (!earlier || !later) return false
  if (deltaMs !== undefined && Number.isFinite(deltaMs) && Math.abs(deltaMs) > DUPLICATE_REPLY_WINDOW_MS) {
    return false
  }
  const a = normalizeForDup(earlier)
  const b = normalizeForDup(later)
  if (a.length < MIN_DUP_CHARS || b.length < MIN_DUP_CHARS) return false
  if (b.length > a.length * 1.25) return false
  if (a === b) return true

  const gramsA = charBigrams(a)
  const gramsB = charBigrams(b)
  let totalB = 0
  let overlap = 0
  for (const [gram, countB] of gramsB) {
    totalB += countB
    overlap += Math.min(countB, gramsA.get(gram) ?? 0)
  }
  return totalB > 0 && overlap / totalB >= DUP_OVERLAP_RATIO
}

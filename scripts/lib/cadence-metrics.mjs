/**
 * 复杂 Markdown 出字指标（A6）：
 * - 保留原综合指标（combined: cv / maxGapMs）用于与历史基线对照；
 * - 单列正文指标（prose: 剔除 Mermaid 围栏跨段）与出图延迟（mermaid: 闭合围栏到 SVG 就绪的耗时）。
 */

export const CADENCE_THRESHOLDS = {
  maxCv: 0.4,
  maxGapMs: 100,
  maxMermaidRenderMs: 300
}

function stats(steps) {
  if (!steps.length) return { mean: 0, cv: 0 }
  const mean = steps.reduce((a, b) => a + b, 0) / steps.length
  if (mean <= 0) return { mean: 0, cv: 0 }
  const variance = steps.reduce((acc, value) => acc + (value - mean) ** 2, 0) / steps.length
  return { mean, cv: Math.sqrt(variance) / mean }
}

/**
 * @param {{
 *   windows: Array<{ chars: number; gapMs: number; inMermaidFence?: boolean }>,
 *   mermaidRenders?: Array<{ fenceClosedAtMs: number; svgReadyAtMs: number }>
 * }} sample
 */
export function evaluateMarkdownCadence(sample) {
  const windows = sample?.windows ?? []
  const renders = sample?.mermaidRenders ?? []

  const allSteps = windows.map((w) => w.chars)
  const combinedMaxGapMs = windows.reduce((max, w) => Math.max(max, w.gapMs), 0)
  const combinedCv = Number(stats(allSteps).cv.toFixed(4))

  const proseWindows = windows.filter((w) => !w.inMermaidFence)
  const proseSteps = proseWindows.map((w) => w.chars)
  const proseMaxGapMs = proseWindows.reduce((max, w) => Math.max(max, w.gapMs), 0)
  const proseCv = Number(stats(proseSteps).cv.toFixed(4))

  const mermaidDelays = renders.map((r) => Math.max(0, r.svgReadyAtMs - r.fenceClosedAtMs))
  const maxMermaidDelayMs = mermaidDelays.reduce((max, d) => Math.max(max, d), 0)

  return {
    combined: {
      cv: combinedCv,
      maxGapMs: combinedMaxGapMs,
      pass: combinedCv < CADENCE_THRESHOLDS.maxCv && combinedMaxGapMs < CADENCE_THRESHOLDS.maxGapMs
    },
    prose: {
      cv: proseCv,
      maxGapMs: proseMaxGapMs,
      pass: proseCv < CADENCE_THRESHOLDS.maxCv && proseMaxGapMs < CADENCE_THRESHOLDS.maxGapMs
    },
    mermaid: {
      count: mermaidDelays.length,
      maxRenderMs: maxMermaidDelayMs,
      delaysMs: mermaidDelays,
      pass: maxMermaidDelayMs < CADENCE_THRESHOLDS.maxMermaidRenderMs
    },
    pass:
      proseCv < CADENCE_THRESHOLDS.maxCv &&
      proseMaxGapMs < CADENCE_THRESHOLDS.maxGapMs &&
      maxMermaidDelayMs < CADENCE_THRESHOLDS.maxMermaidRenderMs
  }
}

const WINDOW_MS = 100
const BACKLOG_CHARS = 22

function sourcePositions(source, visible) {
  const positions = [0]
  let at = 0
  let missed = 0
  for (const char of visible) {
    const found = source.indexOf(char, at)
    // 帧里的 n 和源码偏移都来自 String.length，代理对占两个位置。
    if (char.length === 2) positions.push(at)
    if (found < 0) missed += char.length
    else at = found + char.length
    positions.push(at)
  }
  return { positions, missed }
}

function mermaidRanges(source) {
  return [...source.matchAll(/^```mermaid[^\n]*\n[\s\S]*?^```[^\n]*(?:\n|$)/gm)].map((m) => [m.index, m.index + m[0].length])
}

/**
 * 逐帧采样换算成 evaluateMarkdownCadence 的输入。
 * 可见字按顺序贪心映射到源码位置，是近似；停顿只算「已收到、还没显示」超过 22 字时的部分。
 * 只算收字期间的整窗，末包之后的收尾不算。
 *
 * @param {{
 *   frames: Array<{ t: number; n: number; svg?: number }>,
 *   arrivals: Array<{ t: number; len: number }>,
 *   source: string,
 *   visible: string
 * }} recording n 是当时可见的非空白字数，visible 是最终可见的非空白文本
 */
export function cadenceSampleFromFrames({ frames, arrivals, source, visible }) {
  if (!visible) throw new Error('采样里没有可见正文')
  const { positions, missed } = sourcePositions(source, visible)
  const fences = mermaidRanges(source)
  const total = positions.length - 1
  const firstArrival = arrivals.find((a) => a.len > 0)?.t ?? 0
  const begin = frames.findIndex((f) => f.t >= firstArrival)
  const lastArrival = arrivals.at(-1)?.t ?? 0
  const end = frames.findLastIndex((f) => f.t <= lastArrival)
  if (begin < 0 || end <= begin || (frames.at(-1)?.n ?? 0) < total) throw new Error('采样没有覆盖到正文全部显示')

  const windows = []
  const openWindow = (t, from) => ({ start: t, from, to: from, chars: 0, gapMs: 0, inMermaidFence: false })
  let arrivalIndex = 0
  let arrived = 0
  let shown = positions[Math.min(frames[begin].n, total)]
  let current = openWindow(frames[begin].t, shown)
  let waitingSince = null
  for (let i = begin; i <= end; i++) {
    const { t, n } = frames[i]
    if (t - current.start >= WINDOW_MS) {
      windows.push(current)
      current = openWindow(current.start + WINDOW_MS * Math.floor((t - current.start) / WINDOW_MS), shown)
    }
    const position = Math.max(shown, positions[Math.min(n, total)])
    if (position > shown) {
      if (waitingSince !== null) current.gapMs = Math.max(current.gapMs, t - waitingSince)
      if (fences.some(([from, to]) => position > from && shown < to)) current.inMermaidFence = true
      shown = position
      current.to = position
      waitingSince = null
    }
    while (arrivalIndex < arrivals.length && arrivals[arrivalIndex].t <= t) arrived = arrivals[arrivalIndex++].len
    if (waitingSince === null && arrived - shown > BACKLOG_CHARS) waitingSince = t
  }

  const mermaidRenders = fences.flatMap(([, to], index) => {
    const closed = arrivals.find((a) => a.len >= to)
    const ready = frames.find((f) => (f.svg ?? 0) > index)
    return closed && ready ? [{ fenceClosedAtMs: closed.t, svgReadyAtMs: ready.t }] : []
  })
  return {
    windows: windows.map((w) => ({ chars: w.to - w.from, gapMs: Math.round(w.gapMs * 10) / 10, inMermaidFence: w.inMermaidFence })),
    mermaidRenders,
    missed,
    fences: fences.length
  }
}

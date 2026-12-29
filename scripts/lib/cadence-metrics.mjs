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

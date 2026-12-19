import type { useT } from '../../i18n'
import { readableModelText } from '../../../../shared/workflows'

type T = ReturnType<typeof useT>

export function formatWorkflowTime(t: T, ms: number): string {
  const seconds = Math.max(0, ms / 1000)
  if (seconds < 60) return t('wf.grid.sec', { s: seconds < 10 ? seconds.toFixed(1) : String(Math.round(seconds)) })
  const whole = Math.round(seconds)
  return t('wf.grid.minSec', { m: Math.floor(whole / 60), s: whole % 60 })
}

export function formatWorkflowCost(cost: number): string {
  return cost < 0.01 ? '<$0.01' : `$${cost.toFixed(2)}`
}

/** 旧版本存下的最新结果是原始 JSON 文本，显示前再转一遍成可读摘要 */
export function readableLatest(text: string, max: number): string {
  const trimmed = text.trim()
  if (!/^[[{]/.test(trimmed)) return text
  try {
    return readableModelText(JSON.parse(trimmed), max)
  } catch {
    return text
  }
}

export function shortModelName(model: string | undefined): string {
  if (!model) return ''
  const slash = model.lastIndexOf('/')
  return slash >= 0 ? model.slice(slash + 1) : model
}

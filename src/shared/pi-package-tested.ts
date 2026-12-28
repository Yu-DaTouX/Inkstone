import type { PiCompatReport } from './pi-package-compat'

interface TestedPackage {
  name: string
  version: string
  level: 'verified' | 'tui-only'
  summary: string
  summaryEn: string
}

// Windows / PI 1.12.0 / 砚 3f5c39b1b：隔离 RPC 会话，模型端为本地固定响应。
// 仅记录已复核的 npm 发布版本，不按版本范围推断，也不代表安装安全审查。
const tested: readonly TestedPackage[] = [
  {
    name: 'modern-web-guidance', version: '1.0.5', level: 'verified',
    summary: '两项技能均能加载和展开，离线指南检索通过。未测在线更新。',
    summaryEn: 'Both skills loaded and expanded; offline guide search passed. Online updates were not tested.'
  },
  {
    name: '@dietrichgebert/ponytail', version: '5.4.0', level: 'verified',
    summary: '7 个命令和 7 个技能加载成功，6 条快捷命令、三档提示注入和关闭均通过。未测跨会话持久化。',
    summaryEn: '7 commands and 7 skills loaded. Six aliases, all three prompt modes and off passed. Session persistence was not tested.'
  },
  {
    name: '@howaboua/pi-cache-hit-predictor', version: '0.0.2', level: 'tui-only',
    summary: '预测通知仅在终端 TUI 模式下发送。砚使用 RPC，实测切换模型和推理档位都没有通知。',
    summaryEn: 'Predictions are shown only in terminal TUI mode. Switching models and reasoning levels produced no notifications in Inkstone RPC.'
  }
]

export function withPiTestResult(
  report: PiCompatReport, source: string, name: unknown, version: unknown, platform: string | undefined
): PiCompatReport {
  if (platform !== 'win32' || !version || report.level === 'unsupported') return report
  const match = tested.find(entry => entry.name === name && entry.version === version)
  if (!match || (source !== `npm:${name}` && source !== `npm:${name}@${version}`)) return report
  if (match.level === 'verified' && (report.issues.length || (!report.estimated && report.level !== 'likely'))) return report
  const { recommendedFilter: _filter, ...base } = report
  return {
    ...base,
    level: match.level,
    estimated: false,
    testedVersion: match.version,
    summary: `Windows · PI 1.12.0 · ${match.version} 离线 RPC 实测：${match.summary}未评估真实模型输出。`,
    summaryEn: `Windows · PI 1.12.0 · ${match.version} offline RPC test: ${match.summaryEn} Live model output was not evaluated.`,
    supportedCapabilities: match.level === 'tui-only' ? [] : report.supportedCapabilities
  }
}

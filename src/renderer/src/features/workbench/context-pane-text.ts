import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'
import type { AutoCompactDistance } from './context-pane-view'

export type ContextPaneText = typeof ZH

const [ZH, EN] = defineLabels({
  title: ['上下文用量', 'Context usage'],
  unknown: ['—', '—'],
  unknownHint: ['还没有可信的上下文总量；连上模型并收到一次回复后才显示占用。', 'No trusted context total yet; it appears once a model reply reports usage.'],
  afterCompact: ['刚压缩过，等下一次用量回报。', 'Compacted recently; waiting for the next usage report.'],
  distance: [
    (kind: AutoCompactDistance['kind'], remaining: string): string =>
      kind === 'off'
        ? '自动压缩已关闭，模型窗口用满前不会自动压缩。'
        : kind === 'reached'
          ? '已到自动压缩上限，本轮结束后会压缩。'
          : kind === 'limit'
            ? `再用 ${remaining} 触发自动压缩。`
            : `剩余 ${remaining}`,
    (kind: AutoCompactDistance['kind'], remaining: string) =>
      kind === 'off'
        ? 'Auto-compaction is off; nothing compacts until the model window is full.'
        : kind === 'reached'
          ? 'At the auto-compact limit; compaction runs when this turn ends.'
          : kind === 'limit'
            ? `${remaining} more until auto-compaction.`
            : `${remaining} left`,
  ],
  distanceHint: ['接近用满时自动压缩。', 'Auto-compaction runs when the window is nearly full.'],
  lineHint: [(at: string): string => `用到 ${at} 时自动压缩；空心格是压缩线之后的窗口`, (at: string) => `Auto-compaction runs at ${at}; hollow cells are the window past that line`],
  topTools: ['占用最多的工具结果', 'Largest tool results'],
  jumpTo: [(name: string): string => `在对话中定位 ${name}`, (name: string) => `Show ${name} in the conversation`],
  scriptLines: [(lines: number): string => `脚本 · ${lines} 行`, (lines: number) => `script · ${lines} ${lines === 1 ? 'line' : 'lines'}`],
  locateFailed: ['在当前会话中找不到这条工具结果。', 'Could not find this tool result in the current chat.'],
  estimateNote: ['分类与明细按可见消息估算，总量以上方 Agent 回报为准。', 'Categories and details are estimated from visible messages; the Agent total above is authoritative.'],
  compaction: ['压缩记录', 'Compaction history'],
  compactionNone: ['还没有压缩记录', 'No compaction yet'],
  compactionTokens: [
    (before: string, after: string, percent: number | null): string => `${before} → ${after}${percent === null ? '' : ` · 回收 ${percent}%`}`,
    (before: string, after: string, percent: number | null) => `${before} → ${after}${percent === null ? '' : ` · reclaimed ${percent}%`}`,
  ],
  compactionBefore: [(before: string): string => `压缩前 ${before}`, (before: string) => `${before} before`],
  compactionSummary: [(tokens: string): string => `摘要约 ${tokens}`, (tokens: string) => `summary ~${tokens}`],
  more: [(count: number): string => `更多（${count}）`, (count: number) => `More (${count})`],
  less: ['收起', 'Show less'],
  compactNow: ['立即压缩', 'Compact now'],
  compacting: ['正在压缩…', 'Compacting…'],
  compactBusy: ['会话运行中，结束后再压缩。', 'The session is running; compact after it finishes.'],
  openSettings: ['打开裁剪与压缩设置', 'Open trim and compaction settings'],
  windowTitle: ['上下文窗口', 'Context window'],
  used: ['已用', 'Used'],
  left: [(remaining: string): string => `剩余 ${remaining}`, (remaining: string) => `${remaining} left`],
  loaded: ['已加载', 'Loaded'],
  reclaim: [(percent: number): string => `回收 ${percent}%`, (percent: number) => `reclaimed ${percent}%`]
})

export function contextPaneText(lang: Lang): ContextPaneText {
  return lang === 'en-US' ? EN : ZH
}

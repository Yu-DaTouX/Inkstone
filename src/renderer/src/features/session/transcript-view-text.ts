import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'
import type { TranscriptView } from './transcript-view-model'

interface TranscriptViewText {
  menu: string
  label: string
  description: string
  views: Record<TranscriptView, string>
  viewHints: Record<TranscriptView, string>
  makeDefault: (view: string) => string
  switched: (view: string) => string
}

const [zh, en] = defineLabels<TranscriptViewText>({
  menu: ['显示方式', 'Display'],
  label: ['对话显示方式', 'Conversation display'],
  description: ['思考结束后折进「过程」；Ctrl+O 切换。', 'Reasoning folds into Process; Ctrl+O switches.'],
  views: {
    concise: ['简洁', 'Concise'],
    side: ['侧边推理', 'Side reasoning'],
    thinking: ['思考模式', 'Thinking'],
  },
  viewHints: {
    concise: ['思考实时可见，结束后折叠进「过程」，可展开回看', 'Reasoning visible while it runs, then folded into Process'],
    side: ['推理在正文左侧并排，窗口不够宽时放到正文上方', 'Reasoning left of the reply, above it when too narrow'],
    thinking: ['「过程」默认展开，思考和操作按原顺序显示', 'Process starts expanded, in original order'],
  },
  makeDefault: [(view) => `将「${view}」设为默认`, (view) => `Make ${view} the default`],
  switched: [(view) => `显示方式：${view}`, (view) => `Display: ${view}`]
})

export function transcriptViewText(lang: Lang): TranscriptViewText {
  return lang === 'en-US' ? en : zh
}

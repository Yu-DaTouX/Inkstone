import { useI18n } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'

const [ZH, EN] = defineLabels({
  status: ['已超时', 'Timed out'],
  hint: ['Agent 先按自己的判断继续了，现在回答还能纠正', 'The agent went ahead on its own; answering now can still correct it'],
  answer: ['回答', 'Answer'],
  dismiss: ['不用补答', 'Dismiss'],
  fold: ['收起', 'Collapse'],
  unfold: ['展开', 'Expand']
})

export type LateQuestionText = typeof ZH

export function useLateQuestionText(): LateQuestionText {
  return useI18n().lang === 'en-US' ? EN : ZH
}

import { defineLabels } from '../../../i18n/define-labels'
import type { Lang } from '../../../i18n'

export type ShortcutsText = typeof zh

const [zh, en] = defineLabels({
  note: ['点快捷键录制新键位，Esc 取消。', 'Click a shortcut to record; Esc cancels.'],
  composerTitle: ['输入框', 'Composer'],
  composerNote: ['运行中 Enter 插话，Ctrl+Q 或 Alt+Enter 排队；固定不可改。', 'While running: Enter steers, Ctrl+Q or Alt+Enter queues; fixed.'],
  fixed: ['固定', 'Fixed'],
  or: ['或', 'or'],
  modified: ['已改', 'Changed'],
  recording: ['按下新键位', 'Press new keys'],
  restoreDefault: ['恢复默认', 'Reset'],
  restoreAll: ['全部快捷键恢复默认', 'Reset all shortcuts'],
  conflictFound: ['检测到重复键位：{list}', 'Duplicate bindings: {list}'],
  conflictWith: ['与「{name}」冲突，换一个组合键。', 'Conflicts with “{name}”; pick another combination.'],
  needModifier: ['请带上 Ctrl / Alt / Shift，或用 F1–F24。', 'Include Ctrl / Alt / Shift, or use F1–F24.'],
  emptyBinding: ['没有收到可用按键，请重按。', 'No usable key was received; press again.']
})

export function shortcutsText(lang: Lang): ShortcutsText {
  return lang === 'en-US' ? en : zh
}

export type WorkbenchPaneText = typeof zh
import { defineLabels } from '../../i18n/define-labels'

const [zh, en] = defineLabels({
  logFilter: ['过滤日志', 'Filter logs'],
  logNoMatch: ['没有匹配的日志行。', 'No matching log lines.'],
  clearFilter: ['清除过滤', 'Clear filter'],
  copyLogs: ['复制当前日志', 'Copy visible logs'],
  copied: ['已复制', 'Copied'],
  copyFailed: ['复制日志失败', 'Could not copy the logs']
})

export function workbenchPaneText(lang: string): WorkbenchPaneText {
  return lang === 'en-US' ? en : zh
}

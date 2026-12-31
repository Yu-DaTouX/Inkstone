import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'

export type SplitText = typeof zh

const [zh, en] = defineLabels({
  openHere: ['在此打开', 'Open here'],
  swap: ['交换', 'Swap'],
  moveHere: ['移到这里', 'Move here'],
  splitLeft: ['在左侧分屏', 'Split on the left'],
  splitRight: ['在右侧分屏', 'Split on the right'],
  openWith: ['打开方式', 'Open with'],
  openInSplit: ['分屏', 'Split view'],
  openBelow: ['在下方分屏', 'Split view below'],
  resizeColumns: ['调整面板列宽', 'Resize pane columns'],
  resizeRows: ['调整面板行高', 'Resize pane rows'],
  grip: ['拖动换位，方向键左右移动', 'Drag to reorder, or use the arrow keys'],
  floatSessionBar: ['这一格放不下会话栏，点一下浮出来看', 'No room for the session bar here; click to show it on top'],
  prevPane: ['上一个会话', 'Previous session'],
  nextPane: ['下一个会话', 'Next session'],
  activate: [(title: string): string => `切换到「${title}」`, (title: string) => `Switch to “${title}”`],
  runnerLimit: [(limit: number): string => `最多 ${limit} 个会话能同时运行。其余分屏块先显示记录，点进去时会接管空闲的运行实例。`, (limit: number) => `Up to ${limit} sessions can run at once. Other panes show their history and take over an idle runner when you click into them.`],
  sameCwdRunning: ['同一目录有会话在运行，切过来先只读打开', 'Another session in this folder is running; this one opens read-only first'],
  noRoom: ['分屏已满，先关掉一块再打开', 'Split view is full. Close a pane first.']
})

export function splitText(lang: Lang): SplitText {
  return lang === 'en-US' ? en : zh
}

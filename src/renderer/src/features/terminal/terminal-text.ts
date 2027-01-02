import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'
import { singularizeOne } from '../../../../shared/ui-lang'

export type TerminalText = typeof ZH

const [ZH, EN] = defineLabels({
  activateFirst: ['先激活这条会话，终端才会运行。', 'Activate this session to run the terminal.'],
  starting: ['正在启动终端…', 'Starting terminal…'],
  connecting: ['正在连接终端…', 'Connecting to terminal…'],
  startFailed: ['终端启动失败，可重试', 'Could not start the terminal. You can retry.'],
  attachFailed: ['终端连接失败，可重试', 'Could not connect to the terminal. You can retry.'],
  bufferOverflow: ['终端连接缓冲超限，请重新连接', 'Terminal connection buffer exceeded; reconnect.'],
  tabTitle: ['终端', 'Terminal'],
  tabNumber: [(n: number): string => `终端 ${n}`, (n: number) => `Terminal ${n}`],
  tabs: ['终端标签', 'Terminal tabs'],
  newTab: ['新建终端', 'New terminal'],
  moreTabs: [(n: number): string => `另外 ${n} 个终端`, (n: number) => `${n} more ${n === 1 ? 'terminal' : 'terminals'}`],
  closeTab: ['关闭终端', 'Close terminal'],
  closeOthers: ['关闭其他终端', 'Close other terminals'],
  tabMenu: ['终端标签菜单', 'Terminal tab menu'],
  terminalMenu: ['终端', 'Terminal'],
  viewMenu: ['视图设置', 'View options'],
  fontSize: ['字号', 'Font size'],
  lineHeight: ['行高', 'Line height'],
  cursorStyle: ['光标样式', 'Cursor style'],
  cursorBlink: ['光标闪烁', 'Blink cursor'],
  scrollback: ['回放行数', 'Scrollback'],
  cursorBlock: ['方块', 'Block'],
  cursorBar: ['竖线', 'Bar'],
  cursorUnderline: ['下划线', 'Underline'],
  lines: [(n: number): string => `${n.toLocaleString()} 行`, (n: number) => singularizeOne(`${n.toLocaleString()} lines`)],
  copy: ['复制', 'Copy'],
  paste: ['粘贴', 'Paste'],
  selectAll: ['全选', 'Select all'],
  clear: ['清屏', 'Clear terminal'],
  find: ['在终端中查找', 'Find in terminal'],
  findPlaceholder: ['在终端中查找…', 'Find in terminal…'],
  findPrev: ['上一个匹配', 'Previous match'],
  findNext: ['下一个匹配', 'Next match'],
  findClose: ['关闭查找', 'Close find bar'],
  noResults: ['无结果', 'No results'],
  reload: ['重新加载', 'Reload'],
  listFailed: ['终端列表读取失败，可重试', 'Could not list the terminal tabs. You can retry.'],
  linkHint: [(mac: boolean): string => (mac ? '按住 Cmd 点击打开' : '按住 Ctrl 点击打开'), (mac: boolean) => (mac ? 'Cmd+click to open' : 'Ctrl+click to open')],
  addToChat: ['加入输入框', 'Add to composer'],
  selectionSource: [(label: string, cwd: string): string => (cwd ? `终端「${label}」输出（${cwd}）：` : `终端「${label}」输出：`), (label: string, cwd: string) => (cwd ? `Terminal "${label}" output (${cwd}):` : `Terminal "${label}" output:`)],
  closeConfirmTitle: ['结束运行中的进程？', 'End running processes?'],
  closeConfirmList: ['关闭后，下列进程会被结束：', 'Closing will end these processes:'],
  closeConfirmUnknown: ['终端里还有命令在运行，关闭会结束它。', 'A command is still running in this terminal. Closing will end it.'],
  closeConfirmMore: [(n: number): string => `另有 ${n} 个`, (n: number) => `${n} more`],
  closeConfirmJobs: ['关闭后，Agent 的后台命令会被结束：', 'Closing will end these agent background commands:'],
  closeConfirmAction: ['关闭并结束', 'Close and end'],
  cancel: ['取消', 'Cancel'],
  agentActive: ['Agent 正在操作', 'Agent at work'],
  agentTab: ['Agent 用过的终端', 'Terminal used by the agent'],
  agentJob: [(time: string): string => `Agent 的命令 · 已运行 ${time}`, (time: string) => `Agent command · running ${time}`],
  agentJobHint: ['Agent 在后台跑的命令，结束后会自动通知它', 'Started by the agent in the background. It is told when this ends.'],
  needsConfirm: ['等你确认', 'Needs you']
})

export function terminalText(lang: Lang): TerminalText {
  return lang === 'en-US' ? EN : ZH
}

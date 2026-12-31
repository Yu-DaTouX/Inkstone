import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'

export type PanelUnavailableReason =
  | 'no-session'
  | 'inactive'
  | 'no-repo'
  | 'no-github'
  | 'no-gh-auth'
  | 'no-device'
  | 'no-sdk'
  | 'no-native-session'

export interface RightPanelText {
  panel: string
  tabs: string
  newTab: string
  closeTab: (name: string) => string
  close: string
  closeOthers: string
  closeRight: string
  closeAll: string
  splitRight: string
  splitLeft: string
  moveHere: string
  moveLeft: string
  moveRight: string
  closeColumn: string
  columnN: (n: number) => string
  columnOf: (n: number, total: number) => string
  sheetColumns: string
  sheetColumnsHint: string
  resizeColumns: string
  dockLeft: string
  dockBottom: string
  resizeDock: string
  toDockLeft: string
  toDockBottom: string
  toRightPanel: string
  restore: string
  hidePanel: string
  remoteFollowsFocus: string
  resize: string
  launcherTitle: string
  openInOwnTab: (name: string) => string
  tabMenu: (name: string) => string
  overview: string
  pullRequest: (n: number) => string
  file: string
  subagent: string
  copyPath: string
  reopenPanel: string
  deviceHint: string
  unavailable: Record<PanelUnavailableReason, string>
}

const [ZH, EN] = defineLabels<RightPanelText>({
  panel: ['右侧面板', 'Right panel'],
  tabs: ['面板标签', 'Panel tabs'],
  newTab: ['新建标签', 'New tab'],
  closeTab: [(name) => `关闭「${name}」`, (name) => `Close ${name}`],
  close: ['关闭', 'Close'],
  closeOthers: ['关闭其他标签', 'Close other tabs'],
  closeRight: ['关闭右侧标签', 'Close tabs to the right'],
  closeAll: ['关闭全部标签', 'Close all tabs'],
  splitRight: ['向右拆分', 'Split right'],
  splitLeft: ['向左拆分', 'Split left'],
  moveHere: ['移到此列', 'Move here'],
  moveLeft: ['移到左侧列', 'Move to left column'],
  moveRight: ['移到右侧列', 'Move to right column'],
  closeColumn: ['关闭此列', 'Close column'],
  columnN: [(n) => `第 ${n} 列`, (n) => `Column ${n}`],
  columnOf: [(n, total) => `${n}/${total} 列`, (n, total) => `Column ${n}/${total}`],
  sheetColumns: ['切换分栏', 'Switch column'],
  sheetColumnsHint: ['窗口够宽时恢复分栏', 'Columns return when the window is wide enough'],
  resizeColumns: ['调整列宽', 'Resize columns'],
  dockLeft: ['左侧磁贴', 'Left tile'],
  dockBottom: ['下方磁贴', 'Bottom tile'],
  resizeDock: ['调整磁贴大小', 'Resize tile'],
  toDockLeft: ['作为磁贴放到对话左侧', 'Place as tile left of chat'],
  toDockBottom: ['作为磁贴放到对话下方', 'Place as tile below chat'],
  toRightPanel: ['移回右栏', 'Move back to right panel'],
  restore: ['还原面板', 'Restore panel'],
  hidePanel: ['收起右侧面板', 'Hide right panel'],
  remoteFollowsFocus: ['那台电脑的画面同一时间只能显示在一格里，点一下这一格就换过来', 'That computer can only show in one pane at a time. Click this pane to bring it here.'],
  resize: ['调整右侧面板宽度', 'Resize right panel'],
  launcherTitle: ['打开一个面板', 'Open a surface'],
  openInOwnTab: [(name) => `在单独标签打开「${name}」`, (name) => `Open ${name} in its own tab`],
  tabMenu: [(name) => `「${name}」标签操作`, (name) => `${name} tab actions`],
  overview: ['概览', 'Overview'],
  pullRequest: [(n) => `#${n}`, (n) => `#${n}`],
  file: ['文件', 'File'],
  subagent: ['子 Agent', 'Subagent'],
  copyPath: ['复制路径', 'Copy path'],
  reopenPanel: ['重新打开面板', 'Reopen panel'],
  deviceHint: ['观看 Android 模拟器画面。', 'Watch an Android Emulator.'],
  unavailable: {
    'no-session': ['先打开一个会话或项目。', 'Open a session or project first.'],
    inactive: ['仅在这个会话激活后可用。', 'Only available once this session is active.'],
    'no-repo': ['仅 Git 仓库可用。', 'Available for Git repositories only.'],
    'no-github': ['需要先安装 GitHub CLI（gh）。', 'Install the GitHub CLI (gh) first.'],
    'no-gh-auth': ['需要先登录 GitHub。', 'Sign in to GitHub first.'],
    'no-device': ['没有可用的模拟器或设备。', 'No emulator or device available.'],
    'no-sdk': ['需要先安装 Android SDK。', 'Install the Android SDK first.'],
    'no-native-session': ['需要可用的本机会话服务。', 'The local session service is unavailable.'],
  }
})

export function rightPanelText(lang: Lang): RightPanelText {
  return lang === 'en-US' ? EN : ZH
}

import { defineLabels } from '../../i18n/define-labels'
export type SidebarText = typeof zh

const [zh, en] = defineLabels({
  projectMenu: ['项目操作', 'Project actions'],
  newInWorktree: ['在工作树中新建会话', 'New session in a worktree'],
  iconColor: ['图标颜色', 'Icon color'],
  iconColorAuto: ['自动', 'Automatic'],
  iconColorOption: ['颜色 {n}', 'Color {n}'],
  iconText: ['图标文字…', 'Icon text…'],
  iconTextHint: ['1–2 个字，留空则按项目名自动生成', '1–2 characters. Leave empty to derive from the project name.'],
  iconTextReset: ['恢复自动', 'Use automatic'],
  iconSaveFailed: ['保存项目图标失败，请重试', 'Could not save the project icon. Try again.'],
  restoreProject: ['恢复项目', 'Restore project'],
  restoreProjectFailed: ['恢复项目失败，请重试', 'Could not restore project. Try again.'],
  archiveShelf: ['已归档', 'Archived'],
  showMore: ['显示 {n} 条更多', 'Show {n} more'],
  pin: ['固定会话列表', 'Pin session list'],
  localUser: ['本机', 'This computer'],
  connectionSettings: ['连接设置', 'Connection settings'],
  workingShelf: ['运行中', 'Working'],
  attention: ['会话状态', 'Session status']
})

export function sidebarText(lang: string): SidebarText {
  return lang === 'en-US' ? en : zh
}

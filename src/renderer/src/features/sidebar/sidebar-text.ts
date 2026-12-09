import { defineLabels } from '../../i18n/define-labels'
export type SidebarText = typeof zh

const [zh, en] = defineLabels({
  projectMenu: ['项目操作', 'Project actions'],
  newInWorktree: ['在工作树中新建会话', 'New session in a worktree'],
  pinProject: ['置顶项目', 'Pin project'],
  unpinProject: ['取消置顶', 'Unpin project'],
  pinFailed: ['置顶状态保存失败，请重试', 'Could not update the pin. Try again.'],
  projectSettings: ['项目设置', 'Project settings'],
  projectSettingsFor: ['「{name}」项目设置', 'Project settings for {name}'],
  restoreProject: ['恢复项目', 'Restore project'],
  restoreProjectFailed: ['恢复项目失败，请重试', 'Could not restore project. Try again.'],
  archiveShelf: ['已归档', 'Archived'],
  archiveOpen: ['已归档会话（{n}）', 'Archived sessions ({n})'],
  archiveClose: ['收起已归档', 'Close archived'],
  archiveEmpty: ['没有已归档的会话', 'No archived sessions'],
  hoverMessages: ['{n} 条消息', '{n} messages'],
  hoverCreated: ['创建 {time}', 'Created {time}'],
  hoverUpdated: ['更新 {time}', 'Updated {time}'],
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

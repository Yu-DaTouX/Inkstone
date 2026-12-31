import { defineLabels } from '../i18n/define-labels'
import type { Lang } from '../i18n'

export type V3Text = typeof ZH

const [ZH, EN] = defineLabels({
  back: ['返回', 'Back'],
  sidebarLabel: ['侧栏', 'Sidebar'],
  newChatShortcut: ['新会话（{keys}）', 'New session ({keys})'],
  newSessionTitle: ['新建会话', 'New session'],
  toggleSidebar: ['展开或收起侧栏（Ctrl+B）', 'Show or hide the sidebar (Ctrl+B)'],
  groupUngrouped: ['未归类', 'Ungrouped'],
  newInProject: ['在此项目新建会话', 'New session in this project'],
  settingsEntryHint: ['打开设置', 'Open settings'],
  keepOnTop: ['窗口置顶', 'Keep window on top'],
  translateSession: ['翻译整个会话', 'Translate this session'],
  translateSessionOff: ['显示原文', 'Show original'],
  translateSessionBusy: ['正在翻译，点击显示原文', 'Translating. Click to show the original'],
  sessionBarNoRoom: ['会话栏已自动收起，变宽后恢复', 'Session bar auto-hidden, returns when there is room'],
  sessionBar: ['会话栏', 'Session bar'],
  showSessionBar: ['显示会话栏', 'Show session bar'],
  hideSessionBar: ['隐藏会话栏', 'Hide session bar'],
  sessionMenu: ['会话操作', 'Session actions'],
  deleteConfirmTitle: ['删除这个会话？', 'Delete this session?'],
  deleteConfirmBody: ['「{name}」会移到回收站。', '“{name}” will be moved to the trash.'],
  deleteConfirm: ['删除', 'Delete'],
  cancel: ['取消', 'Cancel']
})

export function withShortcutKeys(label: string, keys: string): string {
  return keys ? label.replace('{keys}', keys) : label.replace(/\s*[（(]\{keys\}[）)]/, '')
}

export function v3Text(lang: Lang): V3Text {
  return lang === 'en-US' ? EN : ZH
}

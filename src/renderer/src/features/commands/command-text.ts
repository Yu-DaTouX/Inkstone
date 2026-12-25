import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'
import type { CommandPrefix } from './command-items'

export interface CommandText {
  paletteLabel: string
  placeholder: string
  footRun: string
  tipLabels: Record<CommandPrefix, string>
  groupAction: string
  groupCommon: string
  groupRecent: string
  groupShell: string
  groupSession: string
  groupMessage: string
  groupGlobalMessage: string
  groupHelp: string
  groupFile: string
  groupContent: string
  fileHint: string
  contentHint: string
  fileEmpty: string
  contentEmpty: string
  fileSearching: string
  fileNoProject: string
  fileFailed: string
  contentPattern: string
  contentTruncated: string
  newSession: string
  focusSearch: string
  toggleSidebar: string
  toggleWorkspace: string
  themeToLight: string
  themeToDark: string
  openSettings: string
  openSideBySide: string
  stopSession: string
  switchModel: string
  permissionToDanger: string
  permissionToAll: string
  permissionToOpen: string
  compactSession: string
  workspaceChanges: string
  workspaceTerminal: string
  workspaceFiles: string
  workspaceBrowser: string
  workspacePreview: string
  settingsPrefix: string
  settingsUsage: string
  roleUser: string
  roleAssistant: string
  roleBash: string
  helpRows: Record<CommandPrefix, string>
  helpDefault: string
  shellHint: string
  shellNoContext: string
  shellNoSession: string
  messageHint: string
  messageSearching: string
  messageFailed: string
  messageMatchesSuffix: string
  archivedBadge: string
  empty: string
  messageEmpty: string
  failed: string
  switchFailed: string
  messageNotFound: string
  sideBySideNoPeer: string
  activationFailed: string
  busy: string
  clear: string
}

const [ZH, EN] = defineLabels<CommandText>({
  paletteLabel: ['命令面板', 'Command palette'],
  placeholder: ['搜索命令、会话或消息内容…', 'Search commands, sessions, or messages…'],
  footRun: ['执行', 'Run'],
  tipLabels: {
    '/': ['命令', 'Commands'],
    '@': ['文件', 'Files'],
    '%': ['内容', 'Content'],
    '#': ['消息', 'Messages'],
    '!': ['Shell', 'Shell'],
    '?': ['全部', 'All']
  },
  groupAction: ['命令', 'Commands'],
  groupCommon: ['常用', 'Common'],
  groupRecent: ['最近', 'Recent'],
  groupShell: ['Shell', 'Shell'],
  groupSession: ['会话', 'Sessions'],
  groupMessage: ['当前会话消息', 'This session'],
  groupGlobalMessage: ['全部会话内容', 'All session content'],
  groupHelp: ['帮助', 'Help'],
  groupFile: ['文件', 'Files'],
  groupContent: ['内容', 'Content'],
  fileHint: ['输入文件名跳到项目里的文件', 'Type a file name to jump to a project file'],
  contentHint: ['输入关键词搜索项目文件内容', 'Type keywords to search project file contents'],
  fileEmpty: ['项目里没有匹配的文件', 'No matching files in this project'],
  contentEmpty: ['项目文件里没有匹配的内容', 'No matching content in project files'],
  fileSearching: ['正在搜索…', 'Searching…'],
  fileNoProject: ['当前会话没有项目目录，无法搜索文件', 'This session has no project folder to search'],
  fileFailed: ['文件搜索失败，可稍后重试', 'File search failed. Try again later.'],
  contentPattern: ['搜索词无效', 'Invalid search text'],
  contentTruncated: ['结果较多，只显示前面一部分', 'Many results; showing the first ones'],
  newSession: ['新建会话', 'New session'],
  focusSearch: ['搜索侧栏', 'Search sidebar'],
  toggleSidebar: ['展开或收起侧栏', 'Show or hide the sidebar'],
  toggleWorkspace: ['展开或收起工作区', 'Show or hide the workspace'],
  themeToLight: ['切换到浅色主题', 'Switch to light theme'],
  themeToDark: ['切换到深色主题', 'Switch to dark theme'],
  openSettings: ['打开设置', 'Open settings'],
  openSideBySide: ['并排打开', 'Open side by side'],
  stopSession: ['停止当前会话', 'Stop current session'],
  switchModel: ['切换模型', 'Switch model'],
  permissionToDanger: ['权限：改为有疑问就问我', 'Permissions: ask when in doubt'],
  permissionToAll: ['权限：改为只拦危险操作', 'Permissions: stop dangerous actions'],
  permissionToOpen: ['权限：改为全部放开', 'Permissions: full access'],
  compactSession: ['压缩对话，腾出空间', 'Compact the conversation to free up room'],
  workspaceChanges: ['工作区 · 改动', 'Workspace · Changes'],
  workspaceTerminal: ['工作区 · 终端', 'Workspace · Terminal'],
  workspaceFiles: ['工作区 · 文件', 'Workspace · Files'],
  workspaceBrowser: ['工作区 · 浏览器', 'Workspace · Browser'],
  workspacePreview: ['工作区 · 预览', 'Workspace · Preview'],
  settingsPrefix: ['设置', 'Settings'],
  settingsUsage: ['个人主页', 'Profile'],
  roleUser: ['你', 'You'],
  roleAssistant: ['助手', 'Assistant'],
  roleBash: ['命令', 'Command'],
  helpRows: {
    '/': ['只看命令：模型、权限、工作区、设置', 'Commands only: model, permissions, workspace, settings'],
    '@': ['找文件：按文件名打开项目里的文件', 'Files: open a project file by name'],
    '%': ['搜内容：在项目文件里全文搜索', 'Content: full-text search in project files'],
    '#': ['搜消息：搜索当前会话与全部历史会话内容', 'Messages: search this session and all past sessions'],
    '!': ['运行命令：和输入框一样，直接在电脑上执行', 'Run a command on your computer, same as the composer'],
    '?': ['显示这段说明', 'Show this help']
  },
  helpDefault: ['不带符号：命令、会话与历史内容一起搜', 'No symbol: search commands, sessions, and history together'],
  shellHint: ['输入命令，回车在当前会话里运行', 'Type a command; Enter runs it in this session'],
  shellNoContext: ['不进上下文', 'Not in context'],
  shellNoSession: ['先打开一个会话', 'Open a session first'],
  messageHint: ['输入关键词搜索当前与全部历史会话消息', 'Type keywords to search messages across all sessions'],
  messageSearching: ['正在搜索全部会话…', 'Searching all sessions…'],
  messageFailed: ['全文搜索失败，可稍后重试', 'Full-text search failed. Try again later.'],
  messageMatchesSuffix: ['处命中', 'matches'],
  archivedBadge: ['已归档', 'Archived'],
  empty: ['没有匹配的命令', 'No matching commands'],
  messageEmpty: ['没有匹配的消息内容', 'No matching messages found'],
  failed: ['操作失败', 'Action failed'],
  switchFailed: ['会话切换未生效', 'Session did not switch'],
  messageNotFound: ['这条消息已不在当前会话中', 'This message is no longer in the current session'],
  sideBySideNoPeer: ['没有可以并排显示的其他会话', 'No other session to show side by side'],
  activationFailed: ['会话未激活，工作区没有打开', 'Session is not active, so the workspace did not open'],
  busy: ['执行中…', 'Running…'],
  clear: ['清除', 'Clear']
})

export function commandText(lang: Lang): CommandText {
  return lang === 'en-US' ? EN : ZH
}

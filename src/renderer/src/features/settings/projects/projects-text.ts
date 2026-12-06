import { defineLabels } from '../../../i18n/define-labels'
import type { Lang } from '../../../i18n'

export type ProjectsText = typeof ZH

const [ZH, EN] = defineLabels({
  scope: ['正在设置', 'Applying settings for'],
  pickProject: ['选择项目', 'Choose a project'],
  archivedTag: ['（已归档）', ' (archived)'],
  empty: ['还没有项目。从侧栏添加一个项目后，可以在这里管理它。', 'No projects yet. Add one from the sidebar to manage it here.'],
  addProject: ['添加项目…', 'Add project…'],
  name: ['名称', 'Name'],
  nameDesc: ['显示在侧栏、项目选择器和会话列表里。', 'Shown in the sidebar, project pickers, and session lists.'],
  nameEmpty: ['项目名称不能为空', 'Project name cannot be empty'],
  icon: ['项目图标', 'Project icon'],
  iconAuto: ['自动', 'Automatic'],
  iconColor: ['颜色', 'Color'],
  iconText: ['图标文字', 'Icon text'],
  iconTextDesc: ['1–2 个字，留空按名称生成', '1–2 characters; empty uses the name'],
  folder: ['文件夹', 'Folder'],
  folderChange: ['修改…', 'Change…'],
  reveal: ['在文件管理器中显示', 'Show in file manager'],
  copyPath: ['复制路径', 'Copy path'],
  copied: ['已复制路径', 'Path copied'],
  pin: ['置顶', 'Pin'],
  pinDesc: ['置顶的项目在项目选择器里排在最前。', 'Pinned projects come first in project pickers.'],
  archive: ['归档', 'Archive'],
  unarchive: ['取消归档', 'Unarchive'],
  archiveDesc: ['从项目选择器里隐藏，会话和文件都保留。', 'Hides the project from project pickers. Sessions and files are kept.'],
  archivedDesc: ['已从项目选择器里隐藏，会话和文件都保留。', 'Hidden from project pickers. Sessions and files are kept.'],
  archiveFailed: ['归档状态保存失败，请重试', 'Could not update archive state. Try again.'],
  danger: ['危险操作', 'Danger zone'],
  remove: ['删除项目', 'Remove project'],
  removeDesc: ['从砚的列表里删除这个项目，可以选择连同会话一起删除。磁盘上的文件不受影响。', 'Removes the project from Inkstone, optionally with its sessions. Files on disk are not touched.'],
  removeAction: ['删除项目…', 'Remove project…'],
  saveFailed: ['保存失败，请重试', 'Could not save. Try again.']
})

export function projectsText(lang: Lang): ProjectsText {
  return lang === 'en-US' ? EN : ZH
}

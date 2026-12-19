import { defineLabels } from '../../../i18n/define-labels'
import type { Lang } from '../../../i18n'

export type ProjectsText = typeof ZH

const [ZH, EN] = defineLabels({
  scope: ['正在设置', 'Applying settings for'],
  pickProject: ['选择项目', 'Choose a project'],
  memory: ['项目记忆', 'Project memory'],
  manageMemory: ['管理记忆', 'Manage memory'],
  archivedTag: ['（已归档）', ' (archived)'],
  empty: ['还没有项目。从侧栏添加一个项目后，可以在这里管理它。', 'No projects yet. Add one from the sidebar to manage it here.'],
  addProject: ['添加项目…', 'Add project…'],
  name: ['名称', 'Name'],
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
  pinDesc: ['在项目选择器里排最前。', 'First in project pickers.'],
  archive: ['归档', 'Archive'],
  unarchive: ['取消归档', 'Unarchive'],
  archiveDesc: ['隐藏，会话和文件保留。', 'Hidden; sessions and files kept.'],
  archivedDesc: ['已隐藏，会话和文件保留。', 'Hidden; sessions and files kept.'],
  archiveFailed: ['归档状态保存失败，请重试', 'Could not update archive state. Try again.'],
  danger: ['危险操作', 'Danger zone'],
  remove: ['删除项目', 'Remove project'],
  removeDesc: ['磁盘上的文件不受影响。', 'Files on disk are untouched.'],
  removeAction: ['删除项目…', 'Remove project…'],
  saveFailed: ['保存失败，请重试', 'Could not save. Try again.']
})

export function projectsText(lang: Lang): ProjectsText {
  return lang === 'en-US' ? EN : ZH
}

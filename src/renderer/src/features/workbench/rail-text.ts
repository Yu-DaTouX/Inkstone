import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'
import type { RailSectionId } from './rail-sections'
import { singularizeOne } from '../../../../shared/ui-lang'

export interface RailText {
  railLabel: string
  sections: Record<RailSectionId, string>
  show: string
  sectionEmpty: string
  reset: string
  sectionsMenu: string
  reorder: (name: string) => string
  pickedUp: (name: string, position: number, count: number) => string
  movedTo: (name: string, position: number, count: number) => string
  dropped: (name: string, position: number, count: number) => string
  cancelled: (name: string) => string
  reorderHint: string
  local: string
  folderMenu: string
  branchMenu: string
  reveal: string
  copyPath: string
  openFiles: string
  copyBranch: string
  openChanges: string
  resizeTiles: string
  outputFiles: (n: number) => string
  changesNone: string
  tasksRunning: (n: number) => string
  tasksEnded: (n: number) => string
  extensionsCount: (n: number) => string
  more: (n: number) => string
  showLess: string
  removeOutput: (name: string) => string
  branchUnknown: string
  gitReadFailed: string
  peakTip: string
  cacheHit: string
  hitShort: string
  linesChanged: (added: number, removed: number) => string
  uncommitted: (n: number) => string
  uncommittedFiles: (n: number) => string
  staged: (n: number) => string
  synced: string
  localOnly: string
  upstream: (name: string) => string
  worktree: string
  compactLeft: string
  windowLeft: string
  compactReached: string
  compactAt: (pct: number) => string
  quotaTimeLeft: (pct: number) => string
  quotaUsed: string
  grants: (n: number) => string
  revoke: string
  revokeFailed: string
}

const [ZH, EN] = defineLabels<RailText>({
  railLabel: ['会话详情', 'Session details'],
  sections: {
    environment: ['环境', 'Environment'],
    stats: ['会话统计', 'Session stats'],
    context: ['上下文', 'Context'],
    usage: ['用量', 'Usage'],
    connectors: ['MCP', 'MCP'],
    outputs: ['产出', 'Outputs'],
    changes: ['本会话改动', 'Session edits'],
    backgroundTasks: ['后台任务', 'Background tasks'],
    extensions: ['扩展', 'Extensions'],
  },
  show: ['显示', 'Show'],
  sectionEmpty: ['暂无', 'Nothing yet'],
  reset: ['恢复默认', 'Reset to defaults'],
  sectionsMenu: ['分区', 'Sections'],
  reorder: [(name) => `调整「${name}」的位置`, (name) => `Reorder ${name}`],
  pickedUp: [(name, position, count) => `已拿起「${name}」，当前第 ${position} / ${count} 个分区`, (name, position, count) => `Picked up ${name}. It is section ${position} of ${count}.`],
  movedTo: [(name, position, count) => `「${name}」移到第 ${position} / ${count} 个分区`, (name, position, count) => `${name} is now section ${position} of ${count}.`],
  dropped: [(name, position, count) => `「${name}」放在第 ${position} / ${count} 个分区`, (name, position, count) => `${name} dropped at section ${position} of ${count}.`],
  cancelled: [(name) => `已取消移动「${name}」`, (name) => `Moving ${name} was cancelled.`],
  reorderHint: ['按空格或回车拿起分区，用上下方向键移动，再按空格或回车放下，Esc 取消。', 'Press Space or Enter to pick up a section, the arrow keys to move it, Space or Enter to drop it, Escape to cancel.'],
  local: ['本机', 'Local'],
  folderMenu: ['项目文件夹操作', 'Project folder actions'],
  branchMenu: ['分支操作', 'Branch actions'],
  reveal: ['在文件夹中显示', 'Show in folder'],
  copyPath: ['复制路径', 'Copy path'],
  openFiles: ['在文件面板打开', 'Open in Files'],
  copyBranch: ['复制分支名', 'Copy branch name'],
  openChanges: ['在变更面板打开', 'Open in Changes'],
  resizeTiles: ['调整会话栏宽度', 'Resize session bar'],
  outputFiles: [(n) => `${n} 个文件`, (n) => (n === 1 ? '1 file' : `${n} files`)],
  changesNone: ['无更改', 'No changes'],
  tasksRunning: [(n) => `${n} 运行中`, (n) => `${n} running`],
  tasksEnded: [(n) => `${n} 已结束`, (n) => `${n} finished`],
  extensionsCount: [(n) => `${n} 项`, (n) => (n === 1 ? '1 item' : `${n} items`)],
  more: [(n) => `更多（${n}）`, (n) => `${n} more`],
  showLess: ['收起', 'Show less'],
  removeOutput: [(name) => `从列表移除「${name}」`, (name) => `Remove ${name} from the list`],
  branchUnknown: ['分支未知', 'Branch unknown'],
  gitReadFailed: ['Git 状态读取失败，稍后自动重试', 'Could not read Git status; retrying shortly'],
  peakTip: ['DeepSeek 高峰时段，按峰价计费', 'DeepSeek peak hours: billed at peak rates'],
  cacheHit: ['缓存命中率', 'Cache hit rate'],
  hitShort: ['命中', 'Hit'],
  linesChanged: [(added, removed) => `新增 ${added} 行，删除 ${removed} 行`, (added, removed) => singularizeOne(`${added} lines added, ${removed} lines removed`)],
  uncommitted: [(n) => `${n} 未提交`, (n) => `${n} uncommitted`],
  uncommittedFiles: [(n) => `${n} 个文件未提交`, (n) => (n === 1 ? '1 uncommitted file' : `${n} uncommitted files`)],
  staged: [(n) => `已暂存 ${n}`, (n) => `${n} staged`],
  synced: ['已同步', 'Up to date'],
  localOnly: ['仅本地', 'Local only'],
  upstream: [(name) => `上游 ${name}`, (name) => `Upstream ${name}`],
  worktree: ['工作树', 'Worktree'],
  compactLeft: ['离自动压缩', 'Until auto-compact'],
  windowLeft: ['剩余', 'Free'],
  compactReached: ['已到自动压缩线', 'At auto-compact line'],
  compactAt: [(pct) => `自动压缩在 ${pct}%`, (pct) => `Auto-compacts at ${pct}%`],
  quotaTimeLeft: [(pct) => `窗口时间还剩 ${pct}%`, (pct) => `${pct}% of the window left`],
  quotaUsed: ['已用', 'used'],
  grants: [(n) => `本会话已允许 ${n} 项`, (n) => `${n} allowed this session`],
  revoke: ['撤销', 'Revoke'],
  revokeFailed: ['没能撤销，请重试', 'Could not revoke. Please try again.']
})

export function railText(lang: Lang): RailText {
  return lang === 'en-US' ? EN : ZH
}

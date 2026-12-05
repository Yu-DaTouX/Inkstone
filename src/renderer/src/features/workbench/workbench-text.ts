import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'
import type { WorkbenchTabId } from './types'
import { singularizeOne } from '../../../../shared/ui-lang'

export interface OverviewText {
  openFull: string
  tiles: {
    env: string
    context: string
    todos: string
    tasks: string
    ext: string
    mcp: string
    changes: string
    quota: string
  }
  noBranch: string
  detached: string
  branchLabel: string
  contextUsed: string
  stopTask: string
  stopFailed: string
  runningSection: (n: number) => string
  finishedSection: (n: number) => string
  showOutput: string
  hideOutput: string
  earlierOutput: string
  taskGone: string
  terminalJobState: Record<import('../../../../shared/terminal-jobs').TerminalJobState, string>
  endedState: Record<'stopped' | 'interrupted' | 'failed' | 'exited' | 'timeout', string>
  exitCode: (code: number) => string
  quotaFailed: string
  quotaExpired: string
  balance: string
  mcpStatus: Record<'ready' | 'connecting' | 'disconnected' | 'needs-auth' | 'error', string>
  changesFiles: (n: number) => string
  changesStaged: string
  changesUnstaged: string
  changesUntracked: string
}

export interface WorkbenchText {
  activateHint: string
  activate: string
  activateFailed: string
  notWired: string
  notWiredHint: string
  paneMenu: (name: string) => string
  moveSide: Record<'left' | 'right' | 'up' | 'down', string>
  moveSideHint: Record<'left' | 'right' | 'up' | 'down', string>
  tabs: Record<WorkbenchTabId, string>
  overview: OverviewText
}

const [ZH, EN] = defineLabels<WorkbenchText>({
  activateHint: ['这个页签需要先在当前会话激活。', 'This tab requires the session to be active first.'],
  activate: ['激活会话', 'Activate session'],
  activateFailed: ['激活会话失败', 'Could not activate the session'],
  notWired: ['尚未接入', 'Not wired yet'],
  notWiredHint: ['这个页签的界面还在接入中。', 'This tab is still being integrated.'],
  paneMenu: [(name) => `${name}设置`, (name) => `${name} settings`],
  moveSide: {
    left: ['移到左侧', 'Move left'],
    right: ['移到右侧', 'Move right'],
    up: ['移到上方', 'Move up'],
    down: ['移到下方', 'Move down'],
  },
  moveSideHint: {
    left: ['按回车移到左侧，Esc 取消。', 'Press Enter to move left, or Escape to cancel.'],
    right: ['按回车移到右侧，Esc 取消。', 'Press Enter to move right, or Escape to cancel.'],
    up: ['按回车移到上方，Esc 取消。', 'Press Enter to move up, or Escape to cancel.'],
    down: ['按回车移到下方，Esc 取消。', 'Press Enter to move down, or Escape to cancel.'],
  },
  tabs: {
    changes: ['更改', 'Changes'],
    terminal: ['终端', 'Terminal'],
    files: ['文件', 'Files'],
    browser: ['浏览器', 'Browser'],
    preview: ['预览', 'Preview'],
    context: ['上下文', 'Context'],
    branch: ['分支', 'Branches'],
    logs: ['日志', 'Logs'],
    quota: ['额度', 'Quota'],
    device: ['设备', 'Device'],
    pullRequests: ['PR', 'Pull requests'],
    trace: ['轨迹', 'Trace'],
  },
  overview: {
    openFull: ['打开', 'Open'],
    tiles: {
      env: ['环境', 'Environment'],
      context: ['上下文', 'Context'],
      todos: ['待办', 'Todos'],
      tasks: ['任务', 'Tasks'],
      ext: ['扩展', 'Extensions'],
      mcp: ['MCP', 'MCP'],
      changes: ['改动', 'Changes'],
      quota: ['额度', 'Quota'],
    },
    noBranch: ['未知分支', 'Unknown branch'],
    detached: ['游离 HEAD', 'Detached HEAD'],
    branchLabel: ['分支', 'Branch'],
    contextUsed: ['已用', 'Used'],
    stopTask: ['停止任务', 'Stop task'],
    stopFailed: ['停止任务失败', 'Could not stop the task'],
    runningSection: [(n) => `运行中 ${n}`, (n) => `Running ${n}`],
    finishedSection: [(n) => `已结束 ${n}`, (n) => `Finished ${n}`],
    showOutput: ['展开输出', 'Show output'],
    hideOutput: ['收起输出', 'Hide output'],
    earlierOutput: ['（更早的输出未显示）', '(Earlier output not shown)'],
    taskGone: ['任务已经结束，无需停止', 'The task already ended; nothing to stop'],
    terminalJobState: {
      running: ['终端运行中', 'Running in terminal'],
      stopping: ['正在停止', 'Stopping'],
      completed: ['已结束', 'Finished'],
      matched: ['已就绪', 'Ready'],
      exited: ['终端已退出', 'Terminal exited'],
      timeout: ['超过时限，仍在运行', 'Past time limit, still running'],
      stopped: ['已停止', 'Stopped'],
    },
    endedState: {
      stopped: ['已停止', 'Stopped'],
      interrupted: ['已中断', 'Interrupted'],
      failed: ['失败', 'Failed'],
      exited: ['已退出', 'Exited'],
      timeout: ['超时', 'Timed out'],
    },
    exitCode: [(code) => `退出码 ${code}`, (code) => `Exit code ${code}`],
    quotaFailed: ['额度查询失败', 'Quota check failed'],
    quotaExpired: ['登录已过期', 'Sign-in expired'],
    balance: ['余额', 'Balance'],
    mcpStatus: {
      ready: ['已连接', 'Connected'],
      connecting: ['连接中', 'Connecting'],
      disconnected: ['未连接', 'Disconnected'],
      'needs-auth': ['需授权', 'Needs auth'],
      error: ['出错', 'Error'],
    },
    changesFiles: [(n) => `${n} 个文件`, (n) => singularizeOne(`${n} files`)],
    changesStaged: ['已暂存', 'Staged'],
    changesUnstaged: ['未暂存', 'Unstaged'],
    changesUntracked: ['未跟踪', 'Untracked'],
  }
})

export function workbenchText(lang: Lang): WorkbenchText {
  return lang === 'en-US' ? EN : ZH
}

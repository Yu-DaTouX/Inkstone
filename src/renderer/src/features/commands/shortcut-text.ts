import type { Lang } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'
import type { ShortcutId } from '../../app/shortcuts'

export interface ShortcutText {
  title: string
  hint: string
  close: string
  groups: {
    global: string
    input: string
    approval: string
    terminal: string
  }
  purposes: Record<ShortcutId, string>
  approval: {
    allow: string
    deny: string
  }
}

const [ZH, EN] = defineLabels<ShortcutText>({
  title: ['快捷键', 'Keyboard shortcuts'],
  hint: ['只读 · 按 Esc 关闭', 'Read-only · press Esc to close'],
  close: ['关闭', 'Close'],
  groups: {
    global: ['全局', 'Global'],
    input: ['输入框', 'Composer'],
    approval: ['审批', 'Approval'],
    terminal: ['终端', 'Terminal'],
  },
  purposes: {
    commandPalette: ['命令面板', 'Command palette'],
    newSession: ['新建会话', 'New session'],
    switchSessionNext: ['切换到最近使用的会话', 'Switch to a recent session'],
    switchSessionPrevious: ['反向切换最近使用的会话', 'Switch recent sessions in reverse'],
    toggleSidebar: ['展开或收起侧栏', 'Show or hide the sidebar'],
    toggleWorkspace: ['展开或收起工作区', 'Show or hide the workspace'],
    openSettings: ['打开设置', 'Open settings'],
    shortcutSheet: ['打开快捷键表', 'Open the shortcut sheet'],
    goBack: ['返回上一处', 'Go back'],
    stopRun: ['停止当前运行', 'Stop the current run'],
    focusComposer: ['聚焦输入框', 'Focus the composer'],
    copyLastReply: ['复制上一条回复', 'Copy the last reply'],
    openTerminal: ['打开终端', 'Open the terminal'],
    workspaceTab1: ['打开改动页签', 'Open the changes tab'],
    workspaceTab2: ['打开终端页签', 'Open the terminal tab'],
    workspaceTab3: ['打开文件页签', 'Open the files tab'],
    workspaceTab4: ['打开浏览器页签', 'Open the browser tab'],
    workspaceTab5: ['打开预览页签', 'Open the preview tab'],
    workspaceTab6: ['打开上下文页签', 'Open the context tab'],
    workspaceClosePane: ['关闭右栏当前标签', 'Close the current right-panel tab'],
    workspaceToggleMaximize: ['最大化或还原当前面板', 'Maximize or restore the focused panel'],
    workspaceNewPanel: ['新建面板标签', 'New panel tab'],
    workspaceReopenPanel: ['重新打开关闭的面板', 'Reopen the last closed panel'],
    splitFocusNext: ['分屏：切到下一块', 'Split view: focus next pane'],
    splitFocusPrevious: ['分屏：切到上一块', 'Split view: focus previous pane'],
    splitNewRight: ['分屏：在右侧打开最近的会话', 'Split view: open a recent session on the right'],
    splitNewBelow: ['分屏：在下方打开最近的会话', 'Split view: open a recent session below'],
    splitClose: ['分屏：关闭当前块', 'Split view: close the focused pane'],
    splitFocusLeft: ['分屏：切到左边一块', 'Split view: focus the pane on the left'],
    splitFocusRight: ['分屏：切到右边一块', 'Split view: focus the pane on the right'],
    splitFocusUp: ['分屏：切到上面一块', 'Split view: focus the pane above'],
    splitFocusDown: ['分屏：切到下面一块', 'Split view: focus the pane below'],
    cycleModel: ['下一个模型', 'Next model'],
    cycleModelBack: ['上一个模型', 'Previous model'],
    cycleThinking: ['切换思考档位', 'Cycle thinking level'],
    quickAsk: ['快速提问', 'Quick ask'],
    cycleTranscriptView: ['切换对话显示方式（简洁 / 侧边推理 / 思考模式）', 'Cycle conversation display (Concise / Side reasoning / Thinking)'],
  },
  approval: {
    allow: ['允许一次', 'Allow once'],
    deny: ['拒绝', 'Deny'],
  }
})

export function shortcutText(lang: Lang): ShortcutText {
  return lang === 'en-US' ? EN : ZH
}

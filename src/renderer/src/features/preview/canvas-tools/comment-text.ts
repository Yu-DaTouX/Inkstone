import type { Lang } from '../../../i18n'
import { defineLabels } from '../../../i18n/define-labels'
import { singularizeOne } from '../../../../../shared/ui-lang'

export type CanvasCommentText = typeof ZH

const [ZH, EN] = defineLabels({
  tool: ['评论', 'Comments'],
  panelTitle: ['画布评论', 'Canvas comments'],
  panelEmpty: ['还没有评论', 'No comments yet'],
  panelHint: ['点选页面元素即可写评论。', 'Click a page element to comment.'],
  composerTitle: ['新建评论', 'New comment'],
  contentLabel: ['评论内容', 'Comment'],
  contentPlaceholder: ['写下你的评论…', 'Write a comment…'],
  save: ['保存', 'Save'],
  cancel: ['取消', 'Cancel'],
  saveHint: ['Ctrl/⌘ + Enter 保存', 'Ctrl/⌘ + Enter to save'],
  selectAll: ['全选', 'Select all'],
  selectRow: [(index: number, summary: string): string => `选择评论 ${index}：${summary}`, (index: number, summary: string) => `Select comment ${index}: ${summary}`],
  send: ['发送选中到聊天', 'Send selected to chat'],
  clearSent: ['清空已发送', 'Clear sent'],
  sent: ['已发送', 'Sent'],
  invalid: ['已失效', 'Stale'],
  invalidHint: ['页面上已找不到这个元素，定位可能不准', 'This element is gone from the page; the pin may be off'],
  locate: ['定位到元素', 'Locate element'],
  edit: ['编辑评论', 'Edit comment'],
  remove: ['删除评论', 'Delete comment'],
  editSave: ['保存修改', 'Save edit'],
  editCancel: ['放弃修改', 'Discard edit'],
  sending: ['正在截图并发送…', 'Capturing and sending…'],
  sendEmpty: ['先勾选要发送的评论', 'Select comments to send first'],
  sendFailed: ['没能插入到聊天输入框，请打开聊天面板后重试', 'Could not insert into the chat composer. Open the chat panel and retry.'],
  sendDone: [(count: number): string => `已把 ${count} 条评论插入聊天输入框`, (count: number) => singularizeOne(`Inserted ${count} comments into the chat composer`)],
  sendPartial: [
    (count: number, images: number): string =>
      images < count ? `已插入 ${count} 条评论，其中 ${images} 张元素截图（其余截图失败，只发了文字）` : `已插入 ${count} 条评论`,
    (count: number, images: number) =>
      images < count ? `Inserted ${count} comments with ${images} element captures (the rest went as text only)` : `Inserted ${count} comments`,
  ],
  countLabel: [(count: number, selected: number): string => (count ? `${count} 条 · 已选 ${selected}` : '0 条'), (count: number, selected: number) => (count ? `${count} · ${selected} selected` : '0')],
  promptHeader: [(file: string): string => `请按下面的画布评论修改 ${file}：`, (file: string) => `Please revise ${file} following the canvas comments below:`],
  promptComment: ['评论：', 'Comment: '],
  stamp: [(time: string): string => `@ ${time}`, (time: string) => `@ ${time}`],
  promptTime: [(seconds: string): string => `时间点：${seconds} 秒`, (seconds: string) => `Time: ${seconds}s`]
})

export const CANVAS_COMMENT_TEXT: Readonly<Record<Lang, CanvasCommentText>> = {
  'zh-CN': ZH,
  'en-US': EN
}

export function canvasCommentText(lang: Lang): CanvasCommentText {
  return CANVAS_COMMENT_TEXT[lang] ?? ZH
}

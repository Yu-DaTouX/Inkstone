import type { Lang } from '../../../i18n'
import { defineLabels } from '../../../i18n/define-labels'
import type { DrawPen } from './draw-model'

export interface DrawPromptEntry {
  name: string
  frame: string
  width: number
  height: number
  texts: readonly string[]
  time?: number | null
}

export interface DrawText {
  lang: Lang
  title: string
  penLabel: string
  pens: Record<DrawPen, string>
  colorLabel: string
  colors: Record<string, string>
  undo: string
  redo: string
  clear: string
  send: string
  sending: string
  sent: string
  sendEmpty: string
  sendFailed: string
  sendBlocked: string
  framesLabel: string
  count: (value: number) => string
  empty: string
  hint: string
  labelInput: string
  labelPlaceholder: string
  prompt: (entry: DrawPromptEntry) => string
}

const [ZH, EN] = defineLabels<DrawText>({
  lang: ['zh-CN', 'en-US'],
  title: ['标注', 'Annotate'],
  penLabel: ['笔形', 'Pen'],
  pens: {
    free: ['画笔', 'Freehand'],
    rect: ['矩形', 'Rectangle'],
    ellipse: ['椭圆', 'Ellipse'],
    arrow: ['箭头', 'Arrow'],
    text: ['文字', 'Text'],
  },
  colorLabel: ['颜色', 'Color'],
  colors: {
    accent: ['蓝色', 'Blue'],
    fail: ['红色', 'Red'],
    ok: ['绿色', 'Green'],
    ask: ['琥珀色', 'Amber'],
    stall: ['橙色', 'Orange'],
  },
  undo: ['撤销', 'Undo'],
  redo: ['重做', 'Redo'],
  clear: ['清空当前画框', 'Clear this frame'],
  send: ['发送到聊天', 'Send to chat'],
  sending: ['正在截图…', 'Capturing…'],
  sent: ['已发送', 'Sent'],
  sendEmpty: ['画框里还没有标注。', 'Nothing drawn in the frames yet.'],
  sendFailed: ['截图或合成失败，标注没有发送。', 'Could not capture or compose the screenshot, so nothing was sent.'],
  sendBlocked: ['聊天输入框没有准备好，标注没有发送。', 'The chat input is not ready, so the annotations were not sent.'],
  framesLabel: ['画框', 'Frames'],
  count: [(value) => `${value} 处标注`, (value) => (value === 1 ? '1 annotation' : `${value} annotations`)],
  empty: ['在画框上拖动圈画，或用文字工具点一下再输入。', 'Drag on a frame to draw, or click with the text pen and type.'],
  hint: ['空格 + 拖动平移画布，Esc 取消正在画的形状，Ctrl/Cmd+Z 撤销', 'Space + drag pans the canvas, Esc cancels the current shape, Ctrl/Cmd+Z undoes'],
  labelInput: ['标注文字', 'Annotation text'],
  labelPlaceholder: ['输入文字，回车确认', 'Type text, Enter to confirm'],
  prompt: [
    (entry) => {
      const at = typeof entry.time === 'number' ? `，时间点 ${entry.time.toFixed(2)} 秒` : ''
      const head = `请按截图里的标注修改 ${entry.name}（${entry.frame} ${entry.width}×${entry.height}${at}）：`
      if (!entry.texts.length) return head
      return [head, ...entry.texts.map((text) => `- ${text}`)].join('\n')
    },
    (entry) => {
      const at = typeof entry.time === 'number' ? `, at ${entry.time.toFixed(2)}s` : ''
      const head = `Please revise ${entry.name} following the annotations in the screenshot (${entry.frame} ${entry.width}×${entry.height}${at}):`
      if (!entry.texts.length) return head
      return [head, ...entry.texts.map((text) => `- ${text}`)].join('\n')
    },
  ]
})

export function drawText(lang: Lang): DrawText {
  return lang === 'en-US' ? EN : ZH
}

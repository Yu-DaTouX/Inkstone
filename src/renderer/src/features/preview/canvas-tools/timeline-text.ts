import type { Lang } from '../../../i18n'
import { defineLabels } from '../../../i18n/define-labels'

export type CanvasTimelineText = typeof ZH

const [ZH, EN] = defineLabels({
  tool: ['时间轴', 'Timeline'],
  panelTitle: ['视频时间轴', 'Video timeline'],
  play: ['播放（空格）', 'Play (Space)'],
  pause: ['暂停（空格）', 'Pause (Space)'],
  prevFrame: ['上一帧（←）', 'Previous frame (←)'],
  nextFrame: ['下一帧（→）', 'Next frame (→)'],
  start: ['回到开头（Home）', 'Back to start (Home)'],
  end: ['跳到结尾（End）', 'Jump to end (End)'],
  scrub: ['播放进度', 'Playback position'],
  trackLabel: [(index: number): string => `轨道 ${index}`, (index: number) => `Track ${index}`],
  clipHint: [(label: string, start: string, end: string): string => `${label}\n${start} → ${end}（点击跳到片段开头）`, (label: string, start: string, end: string) => `${label}\n${start} → ${end} (click to jump to the clip start)`],
  clipCount: [(count: number): string => `${count} 个片段`, (count: number) => (count === 1 ? '1 clip' : `${count} clips`)],
  fallback: ['页面没有 __timelines 控制器，改用页面动画的播放与定位。', 'This page has no __timelines controller; page animations are used for playback and seeking.'],
  frameName: [(width: number, height: number): string => `视频 ${width}×${height}`, (width: number, height: number) => `Video ${width}×${height}`],
  keys: ['空格 播放/暂停 · ←/→ 逐帧 · Shift+←/→ 1 秒 · Home/End 首尾', 'Space play/pause · ←/→ frame · Shift+←/→ 1s · Home/End start/end'],
  exportVideo: ['导出 MP4', 'Export MP4'],
  exportHint: ['逐帧录成 MP4，只录画面、不混音（合成里的 <audio>/<video> 不参与）', 'Rendered frame by frame into MP4; picture only, <audio>/<video> in the composition are not mixed in'],
  exporting: [(frame: number, total: number): string => `导出中 ${frame}/${total} 帧`, (frame: number, total: number) => `Exporting ${frame}/${total} frames`],
  exportReady: [(name: string): string => `已导出 ${name}`, (name: string) => `Exported ${name}`],
  exportCancel: ['取消导出', 'Cancel export'],
  exportOpen: ['打开文件', 'Open file'],
  exportReveal: ['在文件夹中显示', 'Show in folder'],
  exportDismiss: ['关闭', 'Dismiss'],
  exportFailed: [(detail: string): string => `导出失败：${detail}`, (detail: string) => `Export failed: ${detail}`],
  exportFfmpegMissing: ['没有找到 FFmpeg，先装好再试：winget install Gyan.FFmpeg', 'FFmpeg was not found. Install it first: winget install Gyan.FFmpeg']
})

export const CANVAS_TIMELINE_TEXT: Readonly<Record<Lang, CanvasTimelineText>> = {
  'zh-CN': ZH,
  'en-US': EN
}

export function timelineText(lang: Lang): CanvasTimelineText {
  return CANVAS_TIMELINE_TEXT[lang] ?? ZH
}

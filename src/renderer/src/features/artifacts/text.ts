import { useI18n } from '../../i18n'
import { defineLabels } from '../../i18n/define-labels'

export type ArtifactTextKey = keyof typeof EN

const [ZH, EN] = defineLabels({
  fullscreen: ['展开全屏', 'Fullscreen'],
  pip: ['画中画', 'Picture-in-picture'],
  exitFullscreen: ['退出全屏（Esc）', 'Exit fullscreen (Esc)'],
  exitPip: ['关闭画中画', 'Close picture-in-picture'],
  dragHint: ['拖动移动', 'Drag to move'],
  resizeHint: ['拖动缩放（方向键缩放，Alt+方向键移动，Shift 加大步长）', 'Drag to resize (arrow keys resize, Alt+arrows move, Shift for larger steps)']
})

export function artifactText(lang: string, key: ArtifactTextKey): string {
  return (lang === 'en-US' ? EN : ZH)[key]
}

export function useArtifactText(): (key: ArtifactTextKey) => string {
  const { lang } = useI18n()
  return (key) => artifactText(lang, key)
}

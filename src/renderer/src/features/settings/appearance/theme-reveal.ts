import { useStore } from '../../../state/store'
import './theme-reveal.css'

// 切换主题时，新主题从点击处以圆形扩散盖住整个窗口（View Transition）。
// 只在这里提前把 data-theme / data-dark 写上，设置保存后 ShellV3 会写入同样的值；保存失败时还原。
// 减少动效（应用设置或系统）时不播，直接换。

export type ThemeChoice = 'system' | 'light' | 'dark' | 'oled'

interface RevealPoint {
  x: number
  y: number
}

type ViewTransitionDocument = Document & { startViewTransition?: (update: () => void) => { finished: Promise<void> } }

function reducedMotion(): boolean {
  if (useStore.getState().settings?.reduceMotion === true) return true
  if (document.documentElement.dataset.reduceMotion === 'true') return true
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

function resolveTheme(choice: ThemeChoice): { theme: 'light' | 'dark'; dark: 'oled' | 'gray' | null } {
  if (choice === 'light') return { theme: 'light', dark: null }
  if (choice === 'dark' || choice === 'oled') return { theme: 'dark', dark: choice === 'oled' ? 'oled' : 'gray' }
  return { theme: window.matchMedia?.('(prefers-color-scheme: dark)').matches === false ? 'light' : 'dark', dark: null }
}

const noop = (): void => undefined

/** 播放主题扩散动画，返回一个保存失败时用来还原的函数 */
export function revealTheme(choice: ThemeChoice, point: RevealPoint | null): () => void {
  const doc = document as ViewTransitionDocument
  const root = document.documentElement
  const next = resolveTheme(choice)
  const before = { theme: root.dataset.theme, dark: root.dataset.dark }
  const darkChanges = next.theme === 'dark' && next.dark !== null && before.dark !== next.dark
  if ((before.theme === next.theme && !darkChanges) || !doc.startViewTransition || reducedMotion()) return noop

  const width = window.innerWidth
  const height = window.innerHeight
  const x = point?.x ?? width / 2
  const y = point?.y ?? height / 2
  const radius = Math.hypot(Math.max(x, width - x), Math.max(y, height - y))
  root.style.setProperty('--theme-reveal-x', `${Math.round(x)}px`)
  root.style.setProperty('--theme-reveal-y', `${Math.round(y)}px`)
  root.style.setProperty('--theme-reveal-r', `${Math.ceil(radius)}px`)
  root.dataset.themeReveal = ''

  const transition = doc.startViewTransition(() => {
    root.dataset.theme = next.theme
    if (next.dark !== null) root.dataset.dark = next.dark
  })
  void transition.finished.finally(() => {
    delete root.dataset.themeReveal
    root.style.removeProperty('--theme-reveal-x')
    root.style.removeProperty('--theme-reveal-y')
    root.style.removeProperty('--theme-reveal-r')
  })

  return () => {
    if (before.theme !== undefined) root.dataset.theme = before.theme
    if (before.dark !== undefined) root.dataset.dark = before.dark
  }
}

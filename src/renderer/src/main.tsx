// 片头样式必须随入口加载：它是唯一能在 ShellV3 大块之前生效的位置
import './design/boot.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nProvider, currentLang } from './i18n'
import { useStore } from './state/store'
import { startBoot } from './state/boot'
import { useRunsV3 } from './state/runs-v3'
import { useLiveQuota } from './state/live-quota'
import { useRightPanel } from './state/right-panel'
import { useSplitView } from './state/split-view'
import { useUiV3 } from './state/ui-v3'
import { useWorkflows } from './state/workflows'
import { installAudioUnlock, prepareSound } from './lib/sound'
import { installMotionPreferenceReporter } from './lib/motionPreference'
import { installFocusModality } from './lib/focusModality'
import { installWindowResizing } from './lib/windowResizing'
import { installHairline } from './lib/hairline'
import { installDeepLinkNavigation } from './features/deeplink/navigation'
import { installBrowserPreloadRecovery } from './lib/preload-recovery'
import { installIdlePrefetch } from './lib/idle-prefetch'
import { installFrictionRecorder } from './features/friction/install'
import { installErrorReporting } from './features/feedback/install'
import { frameClockStatus, installFrameClock } from './lib/frame-clock'

const root = document.getElementById('root')
if (!root) throw new Error('找不到 #root')

declare global {
  interface Window {
    __yanStore: typeof useStore
    __yanRuns: typeof useRunsV3
    __yanLiveQuota: typeof useLiveQuota
    __yanRightPanel: typeof useRightPanel
    __yanSplit: typeof useSplitView
    __yanUiV3: typeof useUiV3
    __yanFrameClock: typeof frameClockStatus
    __yanWorkflows: typeof useWorkflows
  }
}
const probeMode = window.yan.probeMode || (import.meta.env.DEV && new URLSearchParams(window.location.search).get('probe') === '1')
if (probeMode) {
  window.__yanStore = useStore
  window.__yanRuns = useRunsV3
  window.__yanLiveQuota = useLiveQuota
  window.__yanRightPanel = useRightPanel
  window.__yanSplit = useSplitView
  window.__yanUiV3 = useUiV3
  window.__yanFrameClock = frameClockStatus
  window.__yanWorkflows = useWorkflows
}

installErrorReporting()

startBoot()

installAudioUnlock()

let soundPrepared = false
const prepareSoundOnce = (): void => {
  if (soundPrepared || !useStore.getState().settings?.sound?.enabled) return
  soundPrepared = true
  prepareSound()
}
prepareSoundOnce()
useStore.subscribe(prepareSoundOnce)

installBrowserPreloadRecovery()

installMotionPreferenceReporter()

installFrameClock()

installFocusModality()

installWindowResizing()

installHairline()

installDeepLinkNavigation()

async function mount(): Promise<void> {
  document.documentElement.dataset.ui = 'v3'
  // 先让片头独占一帧：外壳首次渲染会把主线程占住几百毫秒，片头动画要赶在它之前开始。
  // 窗口完全不可见时 rAF 可能不派发，留个兜底，避免外壳一直不挂载
  await new Promise<void>((painted) => {
    const fallback = window.setTimeout(painted, 400)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      window.clearTimeout(fallback)
      painted()
    }))
  })
  performance.mark('yan:shell-import-start')
  const { default: Shell } = await import('./app/ShellV3')
  performance.mark('yan:shell-import-end')
  createRoot(root!).render(
    <StrictMode>
      <I18nProvider>
        <Shell />
      </I18nProvider>
    </StrictMode>
  )
}

installIdlePrefetch()

installFrictionRecorder()

void mount().catch((error: unknown) => {
  console.error('界面外壳加载失败', error)
  document.getElementById('boot')?.remove()
  const title = document.createElement('h1')
  const zh = currentLang() === 'zh-CN'
  title.textContent = zh ? '界面加载失败' : 'The interface failed to load'
  const detail = document.createElement('pre')
  detail.textContent = error instanceof Error ? error.message : String(error)
  const hint = document.createElement('p')
  hint.textContent = zh
    ? '会话与设置不受影响。请重新启动砚；如果仍然失败，请把上面的错误信息反馈给开发者。'
    : 'Your sessions and settings are unaffected. Restart Inkstone; if it still fails, send the error above to the developer.'
  root!.replaceChildren(title, detail, hint)
})

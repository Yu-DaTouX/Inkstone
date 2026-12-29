import { useEffect } from 'react'
import type { Lang } from '../i18n'
import { showToast } from '../ui'
import { useStore } from '../state/store'
import { useUiV3 } from '../state/ui-v3'
import { currentPanelEntry, useRightPanel, type PanelToolKind } from '../state/right-panel'
import { panelSubTabsOf } from '../state/panel-subtabs'
import { reopenLastClosed } from '../state/right-panel-reopen'
import { useTranscriptViews } from '../state/transcript-view'
import { transcriptViewText } from '../features/session/transcript-view-text'
import { sessionViewIdentity, viewMatchesProjectedSession } from '../features/session/view-state'
import { isModalOpen, modalAllowsReopen } from '../lib/modalLayer'
import { newSessionHere } from '../lib/new-session-here'
import { openSettingsDialog } from '../features/settings/root/deep-link'
import { runSplitShortcut } from '../features/split/split-keys'
import { requestNewPanelMenu } from '../features/workbench/RightPanelT3'
import { WORKBENCH_TABS, type WorkbenchTabId } from '../features/workbench/types'
import { resolveV3Shortcut, shortcutOverridesFromSettings } from './shortcuts'

export interface ShellShortcutOptions {
  lang: Lang
  sidebarCompact: boolean
  paletteOpen: boolean
  setPaletteOpen: (open: boolean) => void
  setShortcutSheetOpen: (open: boolean) => void
  toggleWorkspace: () => void
  openWorkspaceTab: (tab: WorkbenchTabId | PanelToolKind) => Promise<boolean>
  stepSessionSwitcher: (shortcut: 'switchSessionNext' | 'switchSessionPrevious', event: KeyboardEvent) => boolean
}

export function useShellShortcuts({
  lang,
  sidebarCompact,
  paletteOpen,
  setPaletteOpen,
  setShortcutSheetOpen,
  toggleWorkspace,
  openWorkspaceTab,
  stepSessionSwitcher
}: ShellShortcutOptions): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || paletteOpen) return
      const target = event.target as HTMLElement | null
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      const shortcut = resolveV3Shortcut({
        key: event.key,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        alt: event.altKey,
        shift: event.shiftKey,
        composing: event.isComposing,
        repeat: event.repeat,
        altGraph: typeof event.getModifierState === 'function' ? event.getModifierState('AltGraph') : false,
        inTerminal: !!target?.closest?.('.xterm'),
        editing: typing
      }, shortcutOverridesFromSettings(useStore.getState().settings))
      if (isModalOpen() && !(shortcut && modalAllowsReopen(shortcut))) return
      if (shortcut) {
        const ui = useUiV3.getState()
        switch (shortcut) {
          case 'commandPalette':
            event.preventDefault()
            setPaletteOpen(true)
            return
          case 'newSession':
            event.preventDefault()
            ui.navigate({ name: 'chat' })
            void newSessionHere()
            return
          case 'switchSessionNext':
          case 'switchSessionPrevious':
            if (stepSessionSwitcher(shortcut, event)) event.preventDefault()
            return
          case 'toggleSidebar':
            event.preventDefault()
            ui.toggleSidebar()
            return
          case 'toggleWorkspace':
            event.preventDefault()
            toggleWorkspace()
            return
          case 'openSettings':
            event.preventDefault()
            openSettingsDialog()
            return
          case 'shortcutSheet':
            event.preventDefault()
            setShortcutSheetOpen(true)
            return
          case 'goBack':
            event.preventDefault()
            ui.goBack()
            return
          case 'focusComposer':
            event.preventDefault()
            useStore.getState().requestComposerFocus({})
            return
          case 'copyLastReply':
            event.preventDefault()
            void useStore.getState().copyLastReply()
            return
          case 'stopRun': {
            const s = useStore.getState()
            const view = sessionViewIdentity({ peekedSessionId: s.peekedSessionId, peekedPath: s.peekedPath, session: s.session })
            const running = viewMatchesProjectedSession(view, s.session) && (!!s.session?.isAgentRunning || !!s.session?.isStreaming)
            event.preventDefault()
            if (running) void s.abort()
            return
          }
          case 'openTerminal':
            event.preventDefault()
            void openWorkspaceTab('terminal')
            return
          case 'cycleTranscriptView': {
            if (ui.route.name !== 'chat') return
            event.preventDefault()
            const s = useStore.getState()
            const view = sessionViewIdentity({ peekedSessionId: s.peekedSessionId, peekedPath: s.peekedPath, session: s.session })
            const text = transcriptViewText(lang)
            showToast(text.switched(text.views[useTranscriptViews.getState().cycle(view.sessionId)]), { timeout: 1800 })
            return
          }
          case 'workspaceTab1':
          case 'workspaceTab2':
          case 'workspaceTab3':
          case 'workspaceTab4':
          case 'workspaceTab5':
          case 'workspaceTab6': {
            event.preventDefault()
            const tab = WORKBENCH_TABS[Number(shortcut.slice('workspaceTab'.length)) - 1]
            if (tab) void openWorkspaceTab(tab)
            return
          }
          case 'workspaceClosePane': {
            const entry = currentPanelEntry()
            if (useUiV3.getState().route.name !== 'chat' || !entry.open || !entry.active) return
            event.preventDefault()
            const page = panelSubTabsOf(useRightPanel.getState().key, entry.active)
            if (page?.active) page.actions.close(page.active)
            else useRightPanel.getState().close(entry.active)
            return
          }
          case 'workspaceNewPanel': {
            if (useUiV3.getState().route.name !== 'chat') return
            event.preventDefault()
            if (!currentPanelEntry().open) useRightPanel.getState().setOpen(true)
            requestNewPanelMenu()
            return
          }
          case 'workspaceReopenPanel': {
            if (useUiV3.getState().route.name !== 'chat') return
            event.preventDefault()
            void reopenLastClosed()
            return
          }
          case 'workspaceToggleMaximize': {
            const entry = currentPanelEntry()
            if (useUiV3.getState().route.name !== 'chat' || !entry.open || !entry.surfaces.length) return
            event.preventDefault()
            useRightPanel.getState().setMaximized(!entry.maximized)
            return
          }
          default:
            if (ui.route.name === 'chat' && runSplitShortcut(shortcut, event.target)) {
              event.preventDefault()
              return
            }
        }
      }
      if (event.key === 'Escape' && !typing) {
        const ui = useUiV3.getState()
        if (currentPanelEntry().maximized && currentPanelEntry().open) useRightPanel.getState().setMaximized(false)
        else if (ui.route.name !== 'chat') ui.goBack()
        else if (sidebarCompact && ui.sidebarOpen) ui.setSidebarOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sidebarCompact, paletteOpen, setPaletteOpen, setShortcutSheetOpen, toggleWorkspace, openWorkspaceTab, lang, stepSessionSwitcher])
}

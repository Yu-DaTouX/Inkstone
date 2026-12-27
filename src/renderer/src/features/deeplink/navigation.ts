import type { DeepLinkIntent } from '../../../../shared/ipc'
import { useStore } from '../../state/store'
import { useUiV3 } from '../../state/ui-v3'
import { appendBlock } from '../composer/composer-text'

export function applyDeepLink(intent: DeepLinkIntent): void {
  const ui = useUiV3.getState()
  const store = useStore.getState()
  switch (intent.action) {
    case 'session': {
      ui.navigate({ name: 'chat' })
      const local = store.sessions.find((s) => s.id === intent.sessionId)?.path
      if (local) {
        void store.switchSession(local)
        return
      }
      void window.yan
        .listSessions()
        .then((list) => {
          const hit = list.find((s) => s.id === intent.sessionId)
          if (hit) void useStore.getState().switchSession(hit.path)
        })
        .catch(() => {
        })
      return
    }
    case 'new-session': {
      ui.navigate({ name: 'chat' })
      void store.newSession({ scope: 'global' }).then((res) => {
        if (!res.ok || !intent.text) return
        const current = useStore.getState()
        const visible = current.peekedSessionId ?? (current.peekedPath ? undefined : current.session?.sessionId)
        const loadingTarget = !current.peekedPath && !visible && res.runId && res.runId === current.activeRunnerId
        if ((res.sessionId && visible === res.sessionId) || loadingTarget) {
          current.injectComposerText(intent.text)
          return
        }
        const key = res.sessionId || (res.runId && `run:${res.runId}`)
        if (key) current.setSessionDraft(appendBlock(current.sessionRuntimes[key]?.draft ?? '', intent.text), key)
      })
      return
    }
    case 'settings': {
      store.openSettings(intent.section)
      return
    }
  }
}

export function installDeepLinkNavigation(): () => void {
  return window.yan.onDeepLink((intent) => applyDeepLink(intent))
}

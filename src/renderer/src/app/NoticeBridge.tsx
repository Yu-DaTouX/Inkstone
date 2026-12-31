import { useEffect, useRef } from 'react'
import { subagentQuotaAttentionProviders, type SubagentRun } from '../../../shared/subagent-run'
import { updateChangedText } from '../../../shared/app-update'
import { displayVersion } from '../../../shared/app-version'
import { toastHeadline } from '../../../shared/toast-text'
import { pick } from '../../../shared/ui-lang'
import { useT, type TFunc } from '../i18n'
import { useStore, type Notice } from '../state/store'
import { acquirePaneBrowserBlocker, usePaneBrowsers } from '../state/slices/browser'
import { showToast, showToastDetails, toastQueue, ToastRegion, type ToastContent, type ToastSource } from '../ui'
import { boxesOverlap } from '../ui/toast-layout'
import { manualUpdateStatus } from '../features/update/update-watch'
import { useUiV3 } from '../state/ui-v3'

const NATIVE_GUARD_TOKEN = 'toast-region'

function visibleBox(selector: string): DOMRect | null {
  for (const element of document.querySelectorAll<HTMLElement>(selector)) {
    const rect = element.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) return rect
  }
  return null
}

// 内置浏览器是主进程的原生视图，永远盖在网页层之上；提醒与它重叠时（面板最大化、窄窗抽屉）
// 走与弹窗相同的遮挡登记，让浏览器换成静态截图，其余情况提醒已由 --toast-inset-right 让开。
function useToastNativeViewGuard(): void {
  useEffect(() => {
    // 分屏时每一格都可能有网页，只让被提醒盖到的那一格换成截图；整窗那一块记在空名字下
    const releases = new Map<string, () => void>()
    let frame = 0
    const apply = (): void => {
      frame = 0
      const toasts = toastQueue.visibleToasts.length > 0 ? visibleBox('.ui-toast-region') : null
      const covered = new Set<string>()
      if (toasts) {
        for (const viewport of document.querySelectorAll<HTMLElement>('.v3-browser__viewport')) {
          const rect = viewport.getBoundingClientRect()
          if (rect.width > 0 && rect.height > 0 && boxesOverlap(toasts, rect)) covered.add(viewport.dataset.paneSession ?? '')
        }
      }
      for (const [session, release] of releases) {
        if (covered.has(session)) continue
        releases.delete(session)
        release()
      }
      for (const session of covered) {
        if (!releases.has(session)) releases.set(session, session ? acquirePaneBrowserBlocker(session, NATIVE_GUARD_TOKEN) : useStore.getState().acquireOverlayBlocker(NATIVE_GUARD_TOKEN))
      }
    }
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(apply)
    }
    const unsubscribe = toastQueue.subscribe(schedule)
    const unsubscribeBrowser = useStore.subscribe((state, previous) => {
      if (state.browserNativeVisible !== previous.browserNativeVisible) schedule()
    })
    const unsubscribePanes = usePaneBrowsers.subscribe(schedule)
    const observer = new MutationObserver(schedule)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    window.addEventListener('resize', schedule)
    schedule()
    return () => {
      unsubscribe()
      unsubscribeBrowser()
      unsubscribePanes()
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      if (frame) cancelAnimationFrame(frame)
      for (const release of releases.values()) release()
      releases.clear()
    }
  }, [])
}

function openNoticeSession(sessionId: string): boolean {
  const state = useStore.getState()
  if (state.session?.sessionId === sessionId) return true
  const path = state.sessions.find((session) => session.id === sessionId)?.path
  if (!path) return false
  useUiV3.getState().navigate({ name: 'chat' })
  void state.switchSession(path)
  return true
}

function noticeSource(notice: Notice, t: TFunc): ToastSource | undefined {
  if (!notice.sessionId) return undefined
  const sessionId = notice.sessionId
  const summary = useStore.getState().sessions.find((session) => session.id === sessionId)
  return {
    label: summary?.title.trim() || t('split.untitled'),
    openLabel: t('ui.toastOpenSource'),
    onOpen: summary ? () => {
      if (useStore.getState().session?.sessionId === sessionId) revealLastError()
      else openNoticeSession(sessionId)
    } : undefined
  }
}

function noticeTitle(notice: Notice, t: TFunc): string {
  if (notice.action === 'search-api-hint') return t('search.apiHint')
  if (notice.action === 'app-update') return !notice.text ? t('update.available') : notice.actionValue === 'introducing' ? t('update.introducing') : notice.actionValue === 'downloaded' ? t('update.noticeDownloaded', { v: displayVersion(notice.text) }) : t('update.notice', { v: displayVersion(notice.text) })
  return toastHeadline(notice.text)
}

function updateAction(phase: string | undefined, version: string, t: TFunc): ToastContent['action'] {
  const fail = (error?: string): void => { if (error) useStore.getState().notify('error', error) }
  if (!version) return undefined
  const onError = (error: unknown): void => fail(error instanceof Error ? error.message : String(error))
  if (phase === 'introducing') return { label: t('update.turnOffAutomatic'), onAction: () => {
    void window.yan.appUpdate.automatic(false).catch(onError)
  } }
  if (phase === 'downloaded') return { label: t('update.restartNow'), onAction: () => {
    void window.yan.appUpdate.install(version).then((result) => { if (!result.ok) fail(result.error) }).catch(onError)
  } }
  if (phase === 'available') return { label: t('update.download'), onAction: () => {
    void window.yan.appUpdate.download(version).then((status) => {
      if (status.latest !== version) fail(updateChangedText())
      else if (status.phase === 'error') fail(status.error)
    }).catch(onError)
  } }
  if (phase === 'manual') return { label: t('update.getPortable'), onAction: () => {
    void manualUpdateStatus(version).then(async (status) => {
      if (status.downloadUrl) await window.yan.browser.openExternal(status.downloadUrl)
      else await useStore.getState().openBrowser(status.releaseUrl)
    }).catch(onError)
  } }
  return undefined
}

function noticeAction(notice: Notice, t: TFunc): ToastContent['action'] {
  if (notice.action === 'app-update') return updateAction(notice.actionValue, notice.text, t)
  if (notice.action === 'copy-share-link' && notice.actionValue) {
    const url = notice.actionValue
    return { label: t('state.native.copyShareLink'), onAction: () => {
      void navigator.clipboard.writeText(url).catch(() => useStore.getState().notify('error', t('state.error.copyFailedClipboard')))
    } }
  }
  return undefined
}

function revealLastError(): boolean {
  if (useStore.getState().settingsOpen) return false
  const cards = document.querySelectorAll<HTMLElement>('[data-testid="v3-error-card"]')
  const card = cards[cards.length - 1]
  if (!card || !card.isConnected) return false
  card.scrollIntoView({ block: 'center', behavior: 'smooth' })
  card.setAttribute('data-flash', '')
  window.setTimeout(() => card.removeAttribute('data-flash'), 1400)
  return true
}

function noticeDetail(notice: Notice, t: TFunc): ToastContent['detail'] {
  if (notice.action === 'copy-share-link') return undefined
  if (notice.action === 'git-install' || notice.action === 'pwsh-install') return { label: t('ui.toastDetails'), onOpen: () => useStore.getState().openSettings('git') }
  if (notice.action === 'search-api-hint') return { label: t('ui.toastDetails'), onOpen: () => useStore.getState().openSettings('capabilities-tools') }
  if (notice.action === 'app-update' && notice.actionValue === 'introducing') return undefined
  if (notice.action === 'app-update') return { label: t('ui.toastDetails'), onOpen: () => useStore.getState().openSettings('about') }
  if (notice.type === 'error' || notice.type === 'warning') {
    return {
      label: t('ui.toastDetails'),
      onOpen: () => {
        const owned = !notice.sessionId || useStore.getState().session?.sessionId === notice.sessionId
        if (notice.sessionScoped && owned && revealLastError()) return
        showToastDetails({ title: t('ui.toastDetailsTitle'), text: notice.text })
      }
    }
  }
  if (notice.text.replace(/\s+/g, ' ').trim() !== toastHeadline(notice.text)) {
    return {
      label: t('ui.toastDetails'),
      onOpen: () => showToastDetails({ title: t('ui.toastDetailsTitle'), text: notice.text })
    }
  }
  return undefined
}

function useSubagentQuotaToasts(): void {
  const t = useT()
  useEffect(() => {
    const open = new Map<string, string>()
    const reconcile = (runs: readonly SubagentRun[]): void => {
      const providers = subagentQuotaAttentionProviders(runs)
      for (const [provider, key] of open) {
        if (providers.has(provider)) continue
        open.delete(provider)
        toastQueue.close(key)
      }
      for (const provider of providers) {
        if (open.has(provider)) continue
        const key = showToast(pick(`${provider} 的子 Agent 在等额度`, `${provider} subagents are waiting for quota`), {
          tone: 'warning',
          description: pick('可在额度页手动换号，或等额度恢复后自动继续。', 'Switch accounts on the quota page, or wait for quota to reset and the subagents will continue.'),
          detail: { label: t('ui.toastDetails'), onOpen: () => useStore.getState().openSettings('models') },
          timeout: 10000
        })
        open.set(provider, key)
      }
    }
    const unsubscribe = useStore.subscribe((state, previous) => {
      if (state.subagents !== previous.subagents) reconcile(state.subagents)
    })
    reconcile(useStore.getState().subagents)
    return () => {
      unsubscribe()
      for (const key of open.values()) toastQueue.close(key)
    }
  }, [t])
}

export function NoticeBridge() {
  const t = useT()
  const notices = useStore((state) => state.notices)
  const forwarded = useRef(new Set<string>())
  const updateToast = useRef<string | undefined>(undefined)
  useToastNativeViewGuard()
  useSubagentQuotaToasts()
  useEffect(() => {
    for (const notice of notices) {
      const update = notice.action === 'app-update'
      const key = update ? `${notice.id}:${notice.actionValue}:${notice.text}` : notice.id
      if (forwarded.current.has(key)) continue
      forwarded.current.add(key)
      if (update && updateToast.current) toastQueue.close(updateToast.current)
      const title = noticeTitle(notice, t)
      const toast = showToast(title, {
        tone: notice.type === 'error' ? 'danger' : notice.type,
        description: notice.action === 'pwsh-install' ? t('notice.pwshRecommendation') : undefined,
        action: noticeAction(notice, t),
        detail: noticeDetail(notice, t),
        source: noticeSource(notice, t),
        timeout: notice.action ? undefined : notice.type === 'error' || notice.type === 'warning' ? 10000 : undefined
      })
      if (update) updateToast.current = toast
      useStore.getState().dismissNotice(notice.id)
    }
    if (forwarded.current.size > 256) {
      const recent = [...forwarded.current].slice(-128)
      forwarded.current = new Set(recent)
    }
  }, [notices, t])
  return <ToastRegion />
}

import { create } from 'zustand'
import { stripIpcErrorPrefix } from '../../../../shared/ipc-error'
import { uiText } from '../../i18n/ui-text'
import { OverlayBlockers, shouldShowBrowser } from '../browser-visibility'
import { BrowserOpener } from '../../features/browser/browser-open'
import { browserResourceKey } from '../../features/browser/ownership'
import { panelKeyFor, toolSurface, useRightPanel } from '../right-panel'
import { useSplitView } from '../split-view'
import { focusInteractedTile } from '../split-interaction'
import { useUiV3 } from '../ui-v3'
import { requestTerminalTab } from '../../features/terminal/terminal-requests'
import { claimResource, releaseResource, resourceOwner } from '../resource-owners'
import { conversationKeyOf, workspaceKeyFor } from '../workspace-key'
import { viewKeyRef } from '../view-identity'
import { useStore, type Store } from '../store'
import { pushNotice, type SliceContext } from './shared'

let browserSurfaceActive = false

const overlayBlockers = new OverlayBlockers()

export interface PaneBrowserSurface {
  active: boolean
  shown: boolean
  cover: string | null
}

/** 分屏里每个会话的浏览器各有一块位置；这里按会话记它露没露出来，和整窗那一块（browserNativeVisible）分开 */
export const usePaneBrowsers = create<{ bySession: Record<string, PaneBrowserSurface> }>(() => ({ bySession: {} }))
const paneBlockers = new Map<string, OverlayBlockers>()
const NO_PANE_BROWSER: PaneBrowserSurface = Object.freeze({ active: false, shown: false, cover: null })

export function paneBrowserOf(sessionId: string, state = usePaneBrowsers.getState()): PaneBrowserSurface {
  return state.bySession[sessionId] ?? NO_PANE_BROWSER
}

function patchPaneBrowser(sessionId: string, next: Partial<PaneBrowserSurface>): void {
  const current = paneBrowserOf(sessionId)
  usePaneBrowsers.setState((state) => ({ bySession: { ...state.bySession, [sessionId]: { ...current, ...next } } }))
}

let teardown = false
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => { teardown = true })
}

const BROWSER_HIDE_SNAPSHOT_TIMEOUT_MS = 250

interface BrowserSurfacePort {
  /** 分屏里的一格才有；没有就是整窗那一块 */
  sessionId?: string
  desired: boolean
  active: boolean
  shown: boolean
  publish: (shown: boolean, cover?: string | null) => void
}

const visibilitySeq = new Map<string, number>()

// 藏之前先截一张图垫上，免得弹窗一开网页那块变成空白
function applySurface({ sessionId, desired, active, shown, publish }: BrowserSurfacePort): void {
  const slot = sessionId ?? ''
  const args: [] | [string] = sessionId ? [sessionId] : []
  const seq = (visibilitySeq.get(slot) ?? 0) + 1
  visibilitySeq.set(slot, seq)
  const current = (): boolean => visibilitySeq.get(slot) === seq
  if (!desired && shown && active && typeof window.yan.browser.snapshot === 'function') {
    const capture = window.yan.browser.snapshot(...args).catch(() => null).then(async (cover) => {
      if (cover && typeof Image === 'function') {
        const image = new Image()
        image.src = cover
        await image.decode().catch(() => undefined)
      }
      return cover
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), BROWSER_HIDE_SNAPSHOT_TIMEOUT_MS)
    })
    void Promise.race([capture, deadline]).finally(() => { if (timer) clearTimeout(timer) }).then((cover) => {
      if (!current()) return
      publish(false, cover)
      requestAnimationFrame(() => {
        if (current()) void window.yan.browser.setVisible(false, ...args)
      })
    })
    return
  }
  if (shown !== desired) publish(desired)
  void window.yan.browser.setVisible(desired, ...args)
}

function browserOpenIn(state: Store, sessionId: string): boolean {
  return (state.browserStates[sessionId] ?? (state.browserState.sessionId === sessionId ? state.browserState : undefined))?.open === true
}

function applyPaneBrowser(get: () => Store, sessionId: string): void {
  if (teardown) return
  const { active, shown } = paneBrowserOf(sessionId)
  applySurface({
    sessionId,
    active,
    shown,
    desired: shouldShowBrowser({
      browserOpen: browserOpenIn(get(), sessionId),
      rightPanelOpen: true,
      activeBrowserSurface: active,
      overlayBlockers: overlayBlockers.size + (paneBlockers.get(sessionId)?.size ?? 0)
    }),
    publish: (next, cover) => patchPaneBrowser(sessionId, { shown: next, ...(cover === undefined ? {} : { cover }) })
  })
}

export function setPaneBrowserActive(sessionId: string, active: boolean): void {
  if (paneBrowserOf(sessionId).active === active) return
  patchPaneBrowser(sessionId, { active })
  applyPaneBrowser(useStore.getState, sessionId)
}

export function acquirePaneBrowserBlocker(sessionId: string, token: string): () => void {
  let blockers = paneBlockers.get(sessionId)
  if (!blockers) paneBlockers.set(sessionId, blockers = new OverlayBlockers())
  const held = blockers
  held.acquire(token)
  applyPaneBrowser(useStore.getState, sessionId)
  return () => {
    held.release(token)
    applyPaneBrowser(useStore.getState, sessionId)
  }
}

export function applyBrowserVisibility(get: () => Store): void {
  if (teardown) return
  for (const [sessionId, pane] of Object.entries(usePaneBrowsers.getState().bySession)) {
    if (pane.active || pane.shown) applyPaneBrowser(get, sessionId)
  }
  const state = get()
  applySurface({
    active: browserSurfaceActive,
    shown: state.browserNativeVisible,
    desired: shouldShowBrowser({
      browserOpen: state.browserState.open,
      rightPanelOpen: true,
      activeBrowserSurface: browserSurfaceActive,
      overlayBlockers: overlayBlockers.size
    }),
    publish: (shown, cover) => useStore.setState({ browserNativeVisible: shown, ...(cover === undefined ? {} : { browserCover: cover }) })
  })
}

export function currentViewOwnerKey(view: Store): string {
  return workspaceKeyFor(viewKeyRef(view))
}

export function revealTerminalPane(get: () => Store, owner: string, terminalId: string): void {
  const viewOwner = currentViewOwnerKey(get())
  const sameOwner = (a: string, b: string): boolean => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()
  if (!sameOwner(owner, viewOwner)) {
    // 分屏里另一格的会话在用终端：在它自己的右栏里打开，焦点不动
    const tile = useSplitView.getState().split?.tiles.find((item) => item.sessionId && sameOwner(owner, workspaceKeyFor(item)))
    if (!tile) return
    useRightPanel.getState().open(toolSurface('terminal'), panelKeyFor(tile.sessionId))
    requestTerminalTab({ ownerKey: workspaceKeyFor(tile), terminalId })
    return
  }
  if (!get().settings?.rightPanelOpen) void get().setRightPanelOpen(true)
  useRightPanel.getState().open(toolSurface('terminal'))
  requestTerminalTab({ ownerKey: viewOwner, terminalId })
}

export function revealBrowserPane(get: () => Store, navigate: boolean): void {
  if (!get().settings?.rightPanelOpen) void get().setRightPanelOpen(true)
  const ui = useUiV3.getState()
  if (navigate) ui.navigate({ name: 'chat' })
  useRightPanel.getState().open(toolSurface('browser'))
  applyBrowserVisibility(get)
}

/** 分屏里没有焦点的会话，浏览器状态变了：代理刚打开就在那一格自己的右栏里露出来，关了就让出归属 */
export function syncPaneBrowser(get: () => Store, sessionId: string, agentArrived: boolean): void {
  if (!useSplitView.getState().split?.tiles.some((tile) => tile.sessionId === sessionId)) return
  if (!browserOpenIn(get(), sessionId)) releaseResource(browserResourceKey(sessionId))
  if (agentArrived) useRightPanel.getState().open(toolSurface('browser'), panelKeyFor(sessionId))
  applyPaneBrowser(get, sessionId)
}

export type BrowserSlice = Pick<Store, 'browserState' | 'browserStates' | 'browserNativeVisible' | 'browserCover' | 'openBrowser' | 'openLink' | 'openExternalChrome' | 'closeExternalChrome' | 'setBrowserSurfaceActive' | 'acquireOverlayBlocker'>

export function createBrowserSlice({ set, get }: SliceContext): BrowserSlice {
  const browserOpener = new BrowserOpener({
    open: (url) => window.yan.browser.open(url, get().peekedSessionId ?? get().session?.sessionId ?? 'workspace'),
    currentOwnerKey: () => currentViewOwnerKey(get()),
    resourceKey: () => browserResourceKey(get().peekedSessionId ?? get().session?.sessionId),
    resourceOwner: (resource) => resourceOwner(resource),
    claimResource: (owner, resource) => claimResource(resource, owner),
    releaseResource: (resource) => releaseResource(resource),
    isBrowserOpen: () => get().browserState.open,
    setBrowserState: (browserState) => {
      if (browserState.sessionId && browserState.sessionId !== (get().peekedSessionId ?? get().session?.sessionId ?? 'workspace')) return
      set({ browserState })
    },
    reveal: () => revealBrowserPane(get, true),
    blocked: (reason) => {
      const text =
        reason === 'foreign-owner'
          ? uiText('state.browser.foreignOwner')
          : uiText('state.browser.busy')
      set({ notices: pushNotice(get().notices, 'warning', text) })
    },
    failed: (message) => {
      set({ notices: pushNotice(get().notices, 'error', stripIpcErrorPrefix(message)) })
    }
  })

  return {
  browserState: { open: false, url: '', title: '', loading: false, canGoBack: false, canGoForward: false },
  browserStates: {},
  browserNativeVisible: false,
  browserCover: null,
  openBrowser: async (url, target) => {
    focusInteractedTile()
    const view = get()
    const owner = target?.key ?? (view.peekedPath || view.peekedSessionId
      ? workspaceKeyFor(viewKeyRef(view))
      : conversationKeyOf(view.session))
    await browserOpener.open({ owner, url, guard: true, takeover: target?.takeover ?? target === undefined })
  },
  openLink: async (url, options) => {
    focusInteractedTile()
    const view = get()
    if (options?.target !== 'builtin' && view.settings?.linkOpenTarget === 'external') {
      await window.yan.browser.openExternal(url).catch(() => undefined)
      return
    }
    const sessionId = view.session?.sessionId ?? view.session?.conversationId ?? ''
    const owner = currentViewOwnerKey(view)
    let decision: string
    try {
      decision = (await window.yan.browser.siteAccess(sessionId, url)).decision
    } catch {
      return
    }
    if (decision === 'deny' || decision === 'forbidden') {
      set({ notices: pushNotice(get().notices, 'error', uiText('state.error.siteBlocked', { url })) })
      return
    }
    if (currentViewOwnerKey(get()) !== owner) return
    await get().openBrowser(url, { key: owner, takeover: true })
  },
  openExternalChrome: async (url) => {
    const res = await window.yan.browser.openExternalChrome(url)
    if (!res.ok) {
      set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.chromeConnectFailed')) })
      return
    }
    set({ browserState: await window.yan.browser.getState() })
  },
  closeExternalChrome: async () => {
    set({ browserState: await window.yan.browser.closeExternalChrome() })
  },
  setBrowserSurfaceActive: (active) => {
    browserSurfaceActive = active
    applyBrowserVisibility(get)
  },
  acquireOverlayBlocker: (token) => {
    overlayBlockers.acquire(token)
    applyBrowserVisibility(get)
    return () => {
      overlayBlockers.release(token)
      applyBrowserVisibility(get)
    }
  },
  }
}

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from 'react'
import { ArrowLeft, ArrowRight, Camera, ExternalLink, Globe, LogIn, Monitor, MonitorSmartphone, Plus, RotateCw, Server, Smartphone, Tablet, X } from '../../ui/icons'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import {
  Button,
  CloseButton,
  EmptyState,
  IconButton,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  MiddleTruncate,
  Notice,
  PanelTab,
  PanelTabList,
  SiteIcon,
  Spinner,
  TextField,
  showToast
} from '../../ui'
import { Button as CossButton } from '../../ui-coss/button'
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '../../ui-coss/menu'
import { Popover, PopoverPopup, useAnchoredPopover } from '../../ui-coss/popover'
import { imageAttachmentFromDataUrl, canvasChatTarget, sendToChat } from '../preview/canvas-share'
import { claimResource, releaseResource, resourceOwner } from '../../state/resource-owners'
import { addressField, addressTarget, isBlankAddress, nextAddressMemory, type AddressMemory } from '../../../../shared/browser-navigation'
import type { BrowserPaneProps } from '../workbench/types'
import { BROWSER_VIEWPORT_PRESETS, browserViewportPreset, isBrowserViewport, type BrowserViewport } from '../../../../shared/browser-viewport'
import { browserText } from './browser-text'
import { browserControlAllowed, browserResourceKey } from './ownership'
import { BrowserStartPage } from './BrowserStartPage'
import { useLoginImport } from './use-login-import'
import { LoginImportConfirm } from './LoginImportConfirm'
import { LoginImportGuide } from './LoginImportGuide'
import { LocalServerList } from './LocalServerList'
import { OVERLAY_TOKEN, acquireBrowserOverlay, browserSetBounds, useBrowserBoundsSync, useBrowserOverlayBlocker, useBrowserSurfaceActive } from './use-browser-surface'
import type { NativeBounds } from './bounds'
import { usePanelPane } from '../../state/right-panel'
import { acquirePaneBrowserBlocker, paneBrowserOf, usePaneBrowsers } from '../../state/slices/browser'
import { withBrowserState } from '../../state/push-consumers'
import { useBrowserSubTabs } from './use-browser-subtabs'
import { usePaneChrome } from '../workbench/pane-chrome'
import './browser.css'

export type { BrowserPaneProps }

const START_PAGE_TOKEN = 'browser-start-page'
const LOAD_ERROR_TOKEN = 'browser-load-error'
const VIEWPORTS = ['responsive', ...Object.keys(BROWSER_VIEWPORT_PRESETS)].filter(isBrowserViewport)
const VIEWPORT_ICONS = { responsive: MonitorSmartphone, mobile: Smartphone, tablet: Tablet, desktop: Monitor } as const
const UNFREEZE_MS = 160

function tabHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0'])

function tabMarkName(url: string, host: string, title: string): string {
  if (!LOOPBACK_HOSTS.has(host)) return host
  if (title) return title
  try {
    return new URL(url).port || host
  } catch {
    return host
  }
}

function Gate({ text, testId }: { text: string; testId: string }): ReactElement {
  return (
    <div className="v3-browser v3-browser--gate" data-testid={testId}>
      <EmptyState size="sm" role="status" title={text} />
    </div>
  )
}

export function BrowserPane({ owner, visible = true }: BrowserPaneProps): ReactElement {
  const t = useT()
  const { lang } = useI18n()
  const text = browserText(lang)
  const state = useStore((s) => s.browserState)
  const openBrowser = useStore((s) => s.openBrowser)
  const viewportRef = useRef<HTMLDivElement>(null)

  const ownerSessionId = owner.sessionId ?? 'workspace'
  // 分屏里每一格的浏览器各有自己的位置和遮挡；整窗时沿用全局那一块
  const paneSession = usePanelPane() ? ownerSessionId : undefined
  const setBounds = useMemo(() => (paneSession ? (bounds: NativeBounds) => window.yan.browser.setBounds(bounds, paneSession) : browserSetBounds), [paneSession])
  const block = useCallback((token: string) => (paneSession ? acquirePaneBrowserBlocker(paneSession, token) : useStore.getState().acquireOverlayBlocker(token)), [paneSession])
  const acquireOverlay = useMemo(() => (paneSession ? () => block(OVERLAY_TOKEN) : acquireBrowserOverlay), [paneSession, block])
  const resource = browserResourceKey(ownerSessionId)
  const browserOwnerKey = resourceOwner(resource)
  const adoptable = owner.active && state.open && browserOwnerKey === undefined
  const driving = owner.active && state.open && !!state.agentSessionId && state.agentSessionId === owner.sessionId
  const staleKey = browserOwnerKey !== undefined && browserOwnerKey !== owner.key && (driving || (!!owner.sessionId && browserOwnerKey === owner.sessionId))
  useEffect(() => {
    if (staleKey) releaseResource(resource)
    if (adoptable || staleKey) claimResource(resource, owner.key)
  }, [adoptable, staleKey, owner.key, resource])

  const owns = adoptable || staleKey || browserOwnerKey === owner.key
  const control = browserControlAllowed({
    owner,
    visible,
    browserOpen: state.open,
    browserOwnerKey: owns ? owner.key : browserOwnerKey
  })
  const controlRef = useRef(control)
  controlRef.current = control
  const [shooting, setShooting] = useState(false)
  const shotToChat = async (): Promise<void> => {
    if (!controlRef.current) return
    const target = canvasChatTarget()
    setShooting(true)
    try {
      const dataUrl = await window.yan.browser.snapshot(paneSession).catch(() => null)
      const image = dataUrl ? imageAttachmentFromDataUrl(dataUrl, 'browser') : null
      if (!image) showToast(text.shotFailed, { tone: 'danger' })
      else if (!sendToChat({ images: [image] }, target)) showToast(text.shotNoComposer, { tone: 'danger' })
    } finally {
      setShooting(false)
    }
  }

  const inView = useBrowserBoundsSync(control, viewportRef, setBounds)
  const surfaceActive = control && inView
  useBrowserSurfaceActive(surfaceActive, owner.key, paneSession)
  useBrowserOverlayBlocker(surfaceActive, viewportRef, acquireOverlay)

  const startPage = control && state.mode !== 'external' && isBlankAddress(state.url)
  useEffect(() => {
    if (!startPage) return
    return block(START_PAGE_TOKEN)
  }, [startPage, block])
  const loadFailed = control && state.mode !== 'external' && !!state.loadError
  const failureReason = state.loadError ? text.loadFailureReason(state.loadError) : null
  useEffect(() => {
    if (!loadFailed) return
    return block(LOAD_ERROR_TOKEN)
  }, [loadFailed, block])

  const sharedVisible = useStore((s) => s.browserNativeVisible)
  const sharedCover = useStore((s) => s.browserCover)
  const paneBrowser = usePaneBrowsers((s) => (paneSession ? paneBrowserOf(paneSession, s) : null))
  const nativeVisible = paneBrowser ? paneBrowser.shown : sharedVisible
  const cover = paneBrowser ? paneBrowser.cover : sharedCover
  const [coverHeld, setCoverHeld] = useState(false)
  useEffect(() => {
    if (!nativeVisible) {
      setCoverHeld(true)
      return
    }
    const timer = setTimeout(() => setCoverHeld(false), UNFREEZE_MS)
    return () => clearTimeout(timer)
  }, [nativeVisible])
  const occludedShot = surfaceActive && !startPage && !loadFailed && (!nativeVisible || coverHeld) ? cover : null
  const shownUrl = isBlankAddress(state.url) ? '' : state.url
  const [typed, setTyped] = useState<string | null>(null)
  const activeTabId = state.activeTabId ?? null
  const hasLoadError = !!state.loadError
  const memoryRef = useRef<AddressMemory>({ requested: null, restored: null })
  const [addressMemory, setAddressMemory] = useState<AddressMemory>(memoryRef.current)
  const { draft, dirty } = addressField(shownUrl, addressMemory, activeTabId, typed)
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const login = useLoginImport(text, visible)
  const { firefoxProfiles, importId, importPhase, importNote, guide: importGuide, connected: importConnected, busy: importBusy, dismissNote, importLogin, importFirefox } = login
  const navSeq = useRef(0)
  const servers = useAnchoredPopover()

  const importLabel = importId ? text.importCancel : text.importLogin
  const importInner = (
    <>
      <LogIn size={14} aria-hidden="true" />
      <span className="v3-browser__import-label">{importLabel}</span>
    </>
  )
  // 作菜单触发器时图标和文字也要放在这个元素上：base-ui 合并 render 元素时它自己的 children 会盖掉 MenuTrigger 的 children
  const importTriggerButton = (onClick?: () => void): ReactElement => (
    <CossButton variant="ghost" size="2xs" className="v3-browser__import" aria-label={importLabel} title={importLabel} data-testid="browser-pane-import" loading={importBusy} onClick={onClick}>
      {importInner}
    </CossButton>
  )
  const importMenu = !importId && firefoxProfiles.length > 0 ? (
    <Menu>
      <MenuTrigger render={importTriggerButton()} />
      <MenuPopup align="end" aria-label={text.importMenuLabel} testId="browser-pane-import-menu">
        <MenuItem id="chrome" label={text.importFromChrome} data-testid="browser-import-chrome" onClick={() => void importLogin()}>
          {text.importFromChrome}
        </MenuItem>
        {firefoxProfiles.map((profile) => {
          const label = text.importFromFirefox(firefoxProfiles.length > 1 ? profile.name : undefined)
          return (
            <MenuItem key={profile.id} id={`ff:${profile.id}`} label={label} data-testid={`browser-import-firefox-${profile.id}`} onClick={() => void importFirefox(profile.id)}>
              {label}
            </MenuItem>
          )
        })}
      </MenuPopup>
    </Menu>
  ) : importTriggerButton(() => void importLogin())
  const importButton = <>{importMenu}<LoginImportConfirm text={text} login={login} /></>
  const importStatus = importId || importNote ? (
    <Notice
      tone={importId ? 'info' : importNote?.tone === 'ok' ? 'ok' : 'fail'}
      compact
      className="v3-browser__import-note"
      data-testid="browser-pane-import-note"
      action={!importId && importNote ? (
        <CloseButton aria-label={text.importDismiss} data-testid="browser-pane-import-dismiss" onPress={dismissNote} />
      ) : undefined}
    >
      {importId ? (
        importPhase === 'waiting' && importGuide ? (
          <LoginImportGuide guide={importGuide} connected={importConnected} waitingText={text.importWaiting} />
        ) : importPhase === 'waiting' ? (
          <span className="v3-browser__import-text">
            <span>{text.importWaiting}</span>
            <span className="v3-browser__import-detail">{text.importHint}</span>
          </span>
        ) : text.importing
      ) : importNote?.text}
    </Notice>
  ) : null


  useEffect(() => {
    const next = nextAddressMemory(memoryRef.current, { loading: !!state.loading, shownUrl, tabId: activeTabId, failed: hasLoadError })
    memoryRef.current = next
    setAddressMemory((prev) => (prev.restored === next.restored ? prev : next))
  }, [state.loading, shownUrl, activeTabId, hasLoadError])

  useEffect(() => {
    setTyped(null)
    setError('')
    dismissNote()
  }, [owner.key])

  useEffect(() => {
    if (!owner.active) return
    let current = true
    // 分屏里没有焦点的一格只读自己的状态，不能把「正在看的会话」抢过来
    const read = paneSession ? window.yan.browser.getState(paneSession) : window.yan.browser.activateSession(ownerSessionId)
    void read.then((next) => {
      if (!current) return
      if (paneSession) useStore.setState((s) => ({ browserStates: withBrowserState(s.browserStates, paneSession, next), ...(s.browserState.sessionId === paneSession ? { browserState: next } : {}) }))
      else useStore.setState({ browserState: next })
    }).catch(() => undefined)
    return () => {
      current = false
    }
  }, [owner.active, ownerSessionId, paneSession])

  const chrome = usePaneChrome()
  useBrowserSubTabs(state, owner.active && state.open && owns, t('browser.newTab'), paneSession)

  const navigate = async (target?: string): Promise<void> => {
    if (!controlRef.current) return
    const value = addressTarget(target ?? draft, useStore.getState().settings?.browserSearchEngine)
    if (!value) return
    const seq = ++navSeq.current
    let ok = false
    let message: string | undefined
    try {
      const result = await window.yan.browser.navigate(value, paneSession)
      ok = result.ok
      message = result.error
    } catch (cause) {
      if (seq === navSeq.current && controlRef.current) {
        setError(cause instanceof Error ? cause.message : t('browser.navigateError'))
      }
      return
    }
    if (seq !== navSeq.current || !controlRef.current) return
    setTyped(null)
    setError(ok ? '' : (message ?? t('browser.navigateError')))
  }

  const restoreAddress = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Escape' || !dirty) return
    event.preventDefault()
    event.stopPropagation()
    navSeq.current++
    setTyped(null)
    setError('')
  }

  const openHere = async (): Promise<void> => {
    if (opening) return
    setOpening(true)
    try {
      await openBrowser(undefined, { key: owner.key, takeover: true })
    } finally {
      setOpening(false)
    }
  }

  if (!owner.active) return <Gate text={text.inactive} testId="browser-pane-inactive" />
  if (!control) {
    if (!state.open && (!browserOwnerKey || browserOwnerKey === owner.key)) {
      return (
        <div className="v3-browser v3-browser--gate" data-testid="browser-pane-not-open">
          <div className="v3-browser__gate-main">
            <EmptyState
              size="sm"
              role="status"
              title={text.notOpen}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid="browser-pane-open"
                  isPending={opening}
                  onPress={() => void openHere()}
                >
                  {opening ? text.opening : text.open}
                </Button>
              }
            />
            {importButton}
            {importStatus}
          </div>
          <LocalServerList
            active={visible}
            onOpen={(url) => void openBrowser(url, { key: owner.key, takeover: true })}
          />
        </div>
      )
    }
    if (!owns) return <Gate text={text.foreignOwner} testId="browser-pane-foreign" />
    return <div className="v3-browser" data-testid="browser-pane-hidden" hidden />
  }

  const tabs = state.tabs ?? []
  const viewport: BrowserViewport = tabs.find((tab) => tab.id === state.activeTabId)?.viewport ?? 'responsive'
  const ViewportIcon = VIEWPORT_ICONS[browserViewportPreset(viewport)?.group ?? 'responsive']
  const newTabButton = (
    <IconButton
      aria-label={t('browser.newTab')}
      size="sm"
      data-testid="browser-pane-new-tab"
      onPress={() => {
        if (controlRef.current) void window.yan.browser.newTab(undefined, paneSession)
      }}
    >
      <Plus size={14} aria-hidden="true" />
    </IconButton>
  )
  const selectBrowserTab = (id: string): void => {
    if (controlRef.current && id !== state.activeTabId) void window.yan.browser.switchTab(id, paneSession)
  }
  const closeBrowserTab = (id: string): void => {
    if (controlRef.current) void window.yan.browser.closeTab(id, paneSession)
  }
  const tabEntries = tabs.map((tab) => {
    const blank = isBlankAddress(tab.url)
    const title = isBlankAddress(tab.title) ? '' : tab.title
    const label = title || (blank ? t('browser.newTab') : tab.url)
    const host = blank ? '' : tabHost(tab.url)
    return {
      id: tab.id,
      label,
      title: !blank && tab.url !== label ? `${label}\n${tab.url}` : label,
      icon: host ? <SiteIcon name={tabMarkName(tab.url, host, title)} src={tab.favicon ?? null} className="v3-browser__tab-mark" /> : <Globe size={14} aria-hidden="true" />
    }
  })
  const serversMenu = (
    <>
      <IconButton
        ref={servers.anchorRef}
        aria-label={t('browser.localServers')}
        aria-expanded={servers.open}
        aria-haspopup="dialog"
        size="sm"
        data-testid="browser-pane-servers-menu"
        onPress={servers.toggle}
      >
        <Server size={14} aria-hidden="true" />
      </IconButton>
      <Popover open={servers.open} onOpenChange={servers.onOpenChange}>
        <PopoverPopup
          anchor={servers.anchorRef}
          align="end"
          className="v3-browser__servers-pop"
          aria-label={t('browser.localServers')}
          testId="browser-pane-servers-pop"
        >
          <LocalServerList
            active={visible}
            compact
            onOpen={(url) => {
              servers.setOpen(false)
              if (controlRef.current) void window.yan.browser.newTab(url, paneSession)
            }}
          />
        </PopoverPopup>
      </Popover>
    </>
  )
  // 右栏里网页已经是右栏标签，这里不再画第二排；单独嵌在别处时仍自带标签行
  const tabRow = chrome ? null : (
    <nav className="v3-browser__tabrow" aria-label={text.tabLabel} data-testid="browser-pane-tabs">
      <PanelTabList label={text.tabLabel} className="v3-browser__htabs" data-testid="browser-pane-htabs" onCloseFocused={closeBrowserTab}>
        {tabEntries.map((tab) => (
          <PanelTab
            key={tab.id}
            id={tab.id}
            label={tab.label}
            title={tab.title}
            icon={tab.icon}
            active={tab.id === state.activeTabId}
            closeLabel={t('browser.closeTab')}
            testId={`browser-pane-tab-${tab.id}`}
            onSelect={() => selectBrowserTab(tab.id)}
            onClose={() => closeBrowserTab(tab.id)}
          />
        ))}
      </PanelTabList>
      {newTabButton}
      {serversMenu}
      {importButton}
    </nav>
  )
  return (
    <div
      className="v3-browser v3-browser--split"
      data-testid="browser-pane"
      data-active={surfaceActive ? '1' : '0'}
      data-layout="horizontal"
    >
      {tabRow}
      <div className="v3-browser__main">

      <div className="v3-browser__toolbar" data-testid="browser-pane-toolbar">
        <IconButton
          size="sm"
          aria-label={t('browser.back')}
          data-testid="browser-pane-back"
          isDisabled={!state.canGoBack}
          onPress={() => {
            if (controlRef.current) void window.yan.browser.back(paneSession)
          }}
        >
          <ArrowLeft size={14} aria-hidden="true" />
        </IconButton>
        <IconButton
          size="sm"
          aria-label={t('browser.forward')}
          data-testid="browser-pane-forward"
          isDisabled={!state.canGoForward}
          onPress={() => {
            if (controlRef.current) void window.yan.browser.forward(paneSession)
          }}
        >
          <ArrowRight size={14} aria-hidden="true" />
        </IconButton>
        <IconButton
          size="sm"
          aria-label={state.loading ? t('browser.stop') : t('browser.reload')}
          data-testid={state.loading ? 'browser-pane-stop' : 'browser-pane-reload'}
          onPress={() => {
            if (!controlRef.current) return
            if (state.loading) void window.yan.browser.stop(paneSession)
            else void window.yan.browser.reload(paneSession)
          }}
        >
          {state.loading ? <X size={14} aria-hidden="true" /> : <RotateCw size={14} aria-hidden="true" />}
        </IconButton>

        <form
          className="v3-browser__address"
          onSubmit={(event) => {
            event.preventDefault()
            void navigate()
          }}
        >
          <TextField
            className="v3-browser__address-field"
            aria-label={t('browser.address')}
            value={draft}
            onChange={(value) => {
              setTyped(value)
            }}
          >
            <InputGroup size="sm">
              <InputGroupAddon align="start" className="v3-browser__address-icon">
                {state.loading ? <Spinner size="sm" label={t('browser.loading')} /> : <Globe size={14} aria-hidden="true" />}
              </InputGroupAddon>
              <InputGroupInput
                aria-label={t('browser.address')}
                data-testid="browser-pane-address"
                spellCheck={false}
                autoComplete="off"
                onKeyDown={restoreAddress}
              />
            </InputGroup>
          </TextField>
        </form>

        <IconButton
          size="sm"
          aria-label={t('browser.openExternal')}
          data-testid="browser-pane-open-external"
          isDisabled={!shownUrl}
          onPress={() => {
            if (controlRef.current) void window.yan.browser.openExternal(state.url || draft)
          }}
        >
          <ExternalLink size={14} aria-hidden="true" />
        </IconButton>
        <IconButton
          size="sm"
          aria-label={text.shotToChat}
          data-testid="browser-pane-shot"
          isDisabled={!shownUrl || shooting}
          onPress={() => void shotToChat()}
        >
          <Camera size={14} aria-hidden="true" />
        </IconButton>
        <Menu>
          <MenuTrigger
            render={
              <CossButton
                variant="ghost"
                size="icon-2xs"
                aria-label={text.viewMenuValue(text.viewportName(viewport))}
                title={text.viewMenuValue(text.viewportName(viewport))}
                aria-pressed={viewport !== 'responsive'}
                data-testid="browser-pane-viewport-menu"
              />
            }
          >
            <ViewportIcon size={14} aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup align="end" aria-label={text.viewMenu}>
            <MenuGroup>
              <MenuGroupLabel>{text.viewport}</MenuGroupLabel>
              <MenuRadioGroup
                value={viewport}
                onValueChange={(key) => {
                  if (isBrowserViewport(key) && controlRef.current) void window.yan.browser.setViewport(key, paneSession)
                }}
              >
                {VIEWPORTS.map((item) => (
                  <MenuRadioItem key={item} id={item} value={item} label={text.viewportName(item)} data-testid={`browser-pane-viewport-${item}`}>
                    {text.viewportName(item)}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          </MenuPopup>
        </Menu>
        {chrome ? (
          <>
            {serversMenu}
            {importButton}
          </>
        ) : null}
      </div>

      {importStatus ? <div className="v3-browser__status">{importStatus}</div> : null}

      {state.loadError || error ? (
        <div className="v3-browser__status" data-testid="browser-pane-status" role="status">
          {state.loadError ? (
            <Notice
              tone="fail"
              compact
              data-testid="browser-pane-load-error"
              action={
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    data-testid="browser-pane-retry"
                    onPress={() => void navigate(state.loadError?.url)}
                  >
                    {t('browser.retry')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    data-testid="browser-pane-error-external"
                    onPress={() => {
                      if (controlRef.current) {
                        void window.yan.browser.openExternal(state.loadError?.url ?? state.url)
                      }
                    }}
                  >
                    {t('browser.openExternal')}
                  </Button>
                </>
              }
            >
              <span title={state.loadError.description} data-testid="browser-pane-error-title">
                {t('browser.pageFailed')}
              </span>
              {failureReason ? (
                <span className="v3-browser__error-reason" data-testid="browser-pane-error-reason">
                  {failureReason}
                </span>
              ) : null}
              <MiddleTruncate className="v3-browser__error-url" value={state.loadError.url} data-testid="browser-pane-error-url" />
            </Notice>
          ) : null}
          {error ? (
            <Notice tone="fail" compact>
              {error}
            </Notice>
          ) : null}
        </div>
      ) : null}

      <div
        className="v3-browser__viewport"
        ref={viewportRef}
        aria-label={text.viewportLabel}
        data-testid="browser-pane-viewport"
        data-pane-session={paneSession}
      >
        {occludedShot ? <img className="v3-browser__frozen" src={occludedShot} alt="" aria-hidden="true" draggable={false} /> : null}
        {startPage ? (
          <BrowserStartPage tabId={state.activeTabId} text={text} onSubmit={(value) => void navigate(value)} />
        ) : null}
      </div>
      </div>
    </div>
  )
}

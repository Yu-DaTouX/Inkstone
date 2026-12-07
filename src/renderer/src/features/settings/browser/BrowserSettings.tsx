import { useEffect, useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Button, ConfirmDialog, ListBoxItem, Select, TextField } from '../../../ui'
import type { UserBrowserStatusView } from '../../../../../shared/ipc'
import { BROWSER_ZOOM_LEVELS, isSearchTemplate, searchEnginePreset, SEARCH_ENGINE_PRESETS } from '../../../../../shared/browser-navigation'
import { AllowedSitesDialog } from '../../browser/AllowedSitesDialog'
import { browserText } from '../../browser/browser-text'
import { useLoginImport } from '../../browser/use-login-import'
import { Segmented, SettingsGroup, SettingsReveal, SettingsRow } from '../root/controls'

const CUSTOM = 'custom'

const TEXT = {
  'zh-CN': {
    section: '浏览器',
    group: '搜索',
    engine: '搜索引擎',
    engineDesc: '内置浏览器地址栏输入的不是网址时，用它搜索。',
    custom: '自定义',
    template: '搜索网址',
    templateDesc: '用 %s 代表搜索词，例如 https://kagi.com/search?q=%s',
    templateInvalid: '需要 http(s) 网址，且包含 %s',
    pagesGroup: '打开与显示',
    linkTarget: '链接打开方式',
    linkTargetDesc: '单击消息、终端和引用里的网址时用哪个浏览器打开；右键菜单仍可选另一种。',
    linkBuiltin: '内置浏览器',
    linkExternal: '系统浏览器',
    zoom: '默认页面缩放',
    zoomDesc: '内置浏览器网页的缩放比例，已打开的标签页也会跟着调整。',
    dataGroup: '网站与数据',
    remoteImages: '远程图片白名单',
    remoteImagesDesc: '名单内站点的图片直接加载，其余先点击。',
    manage: '管理',
    loginImport: '导入登录状态',
    loginFromChrome: 'Chrome / Edge',
    loginFromFirefox: (name?: string) => (name ? `Firefox（${name}）` : 'Firefox'),
    clearData: '清除浏览数据',
    clearDataDesc: '删除内置浏览器的 Cookie、登录状态、网站存储和缓存；已打开的网页刷新后生效。',
    clearDataButton: '清除…',
    clearConfirmTitle: '清除内置浏览器数据？',
    clearConfirmBody: '所有网站都会退出登录，网站保存的本地数据和缓存会被删除，无法恢复。',
    clearConfirm: '清除',
    cancel: '取消',
    cleared: '已清除。',
    clearFailed: '清除失败，请稍后重试。',
    userGroup: '你的浏览器',
    userStatus: '连接状态',
    userStatusDesc: '仅在你批准后操作，只动它打开或你批准的标签。',
    userNone: '未连接',
    userTrusted: '真实输入',
    userStale: '扩展已更新，请在浏览器扩展页点一次重新加载',
    userInstall: '安装扩展',
    userInstallDesc: 'Chrome、Edge：开发者模式下「加载已解压的扩展」选此文件夹；Firefox 140+：拖入 firefox.xpi。',
    userOpenFolder: '打开扩展文件夹'
  },
  'en-US': {
    section: 'Browser',
    group: 'Search',
    engine: 'Search engine',
    engineDesc: 'Used when the built-in browser address bar gets text that is not a URL.',
    custom: 'Custom',
    template: 'Search URL',
    templateDesc: 'Use %s for the query, e.g. https://kagi.com/search?q=%s',
    templateInvalid: 'Needs an http(s) URL containing %s',
    pagesGroup: 'Opening and display',
    linkTarget: 'Open links in',
    linkTargetDesc: 'Which browser opens URLs you click in messages, terminals and citations. The right-click menu still offers the other one.',
    linkBuiltin: 'Built-in browser',
    linkExternal: 'System browser',
    zoom: 'Default page zoom',
    zoomDesc: 'Zoom level for pages in the built-in browser. Open tabs update too.',
    dataGroup: 'Sites and data',
    remoteImages: 'Remote image allowlist',
    remoteImagesDesc: 'Listed sites load directly; others need a click.',
    manage: 'Manage',
    loginImport: 'Import sign-ins',
    loginFromChrome: 'Chrome / Edge',
    loginFromFirefox: (name?: string) => (name ? `Firefox (${name})` : 'Firefox'),
    clearData: 'Clear browsing data',
    clearDataDesc: 'Deletes cookies, sign-ins, site storage and cache in the built-in browser. Reload open pages to apply.',
    clearDataButton: 'Clear…',
    clearConfirmTitle: 'Clear built-in browser data?',
    clearConfirmBody: 'You will be signed out of every site, and site data and cache will be deleted. This cannot be undone.',
    clearConfirm: 'Clear',
    cancel: 'Cancel',
    cleared: 'Cleared.',
    clearFailed: 'Could not clear data. Try again later.',
    userGroup: 'Your browser',
    userStatus: 'Status',
    userStatusDesc: 'Acts only after approval, in tabs it opened or you approved.',
    userNone: 'Not connected',
    userTrusted: 'real input',
    userStale: 'extension updated; reload it once on the browser extensions page',
    userInstall: 'Install the extension',
    userInstallDesc: 'Chrome, Edge: Load unpacked with this folder in Developer mode. Firefox 140+: drag in firefox.xpi.',
    userOpenFolder: 'Open extension folder'
  }
} as const

function useUserBrowserStatus(): UserBrowserStatusView | null {
  const [status, setStatus] = useState<UserBrowserStatusView | null>(null)
  useEffect(() => {
    let alive = true
    const load = (): void => {
      if (document.visibilityState !== 'visible') return
      void window.yan.browser.userBrowserStatus().then((value) => {
        if (alive) setStatus(value)
      }).catch(() => undefined)
    }
    load()
    const id = window.setInterval(load, 5000)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [])
  return status
}

export function BrowserSettings(): ReactElement {
  const { lang } = useI18n()
  const en = lang === 'en-US'
  const text = TEXT[en ? 'en-US' : 'zh-CN']
  const paneText = browserText(lang)
  const engine = useStore((s) => s.settings?.browserSearchEngine)
  const linkTarget = useStore((s) => s.settings?.linkOpenTarget ?? 'builtin')
  const zoom = useStore((s) => s.settings?.browserZoom ?? 1)
  const patchSettings = useStore((s) => s.patchSettings)
  const preset = searchEnginePreset(engine)
  const [customOpen, setCustomOpen] = useState(false)
  const choice = preset && !customOpen ? preset.id : CUSTOM
  const savedTemplate = preset ? '' : engine ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? savedTemplate
  const valid = shown.trim() === '' || isSearchTemplate(shown.trim())
  const [sitesOpen, setSitesOpen] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [clearNote, setClearNote] = useState<'ok' | 'fail' | null>(null)
  const login = useLoginImport(paneText, true)
  const userBrowser = useUserBrowserStatus()

  useEffect(() => {
    if (!clearNote) return
    const timer = setTimeout(() => setClearNote(null), 5000)
    return () => clearTimeout(timer)
  }, [clearNote])

  const commit = (): void => {
    if (draft === null) return
    const next = draft.trim()
    if (!next || !isSearchTemplate(next)) return
    setDraft(null)
    if (next !== savedTemplate) void patchSettings({ browserSearchEngine: next }).catch(() => undefined)
  }

  const clearData = async (): Promise<void> => {
    setClearing(true)
    setClearNote(null)
    try {
      await window.yan.browser.clearData()
      setClearNote('ok')
    } catch {
      setClearNote('fail')
    } finally {
      setClearing(false)
    }
  }

  const loginDescription = login.importId
    ? login.importPhase === 'waiting' ? paneText.importWaiting : paneText.importing
    : login.importNote
      ? login.importNote.tone === 'fail' ? <span className="settings-row__desc--error">{login.importNote.text}</span> : login.importNote.text
      : paneText.importHint

  return (
    <section className="settings-section" aria-label={text.section} data-testid="v3-browser-settings">
      <SettingsGroup title={text.group}>
        <SettingsRow settingId="browser-search-engine" label={text.engine} description={text.engineDesc}>
          <Segmented
            label={text.engine}
            value={choice}
            options={[
              ...SEARCH_ENGINE_PRESETS.map((item) => ({ value: item.id, label: item.name, testId: `v3-browser-engine-${item.id}` })),
              { value: CUSTOM, label: text.custom, testId: 'v3-browser-engine-custom' }
            ]}
            onChange={(value) => {
              if (value === CUSTOM) {
                setCustomOpen(true)
                return
              }
              setCustomOpen(false)
              setDraft(null)
              void patchSettings({ browserSearchEngine: value }).catch(() => undefined)
            }}
          />
        </SettingsRow>
        <SettingsReveal open={choice === CUSTOM}>
          <SettingsRow
            nested
            settingId="browser-search-engine-custom"
            label={text.template}
            description={valid ? text.templateDesc : <span className="settings-row__desc--error">{text.templateInvalid}</span>}
          >
            <TextField
              aria-label={text.template}
              value={shown}
              placeholder="https://example.com/search?q=%s"
              maxLength={512}
              onChange={setDraft}
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) event.target.blur()
              }}
              data-testid="v3-browser-engine-template"
            />
          </SettingsRow>
        </SettingsReveal>
      </SettingsGroup>

      <SettingsGroup title={text.pagesGroup}>
        <SettingsRow settingId="browser-link-target" label={text.linkTarget} description={text.linkTargetDesc}>
          <Segmented
            label={text.linkTarget}
            value={linkTarget}
            options={[
              { value: 'builtin', label: text.linkBuiltin, testId: 'v3-browser-link-builtin' },
              { value: 'external', label: text.linkExternal, testId: 'v3-browser-link-external' }
            ]}
            onChange={(value) => void patchSettings({ linkOpenTarget: value === 'external' ? 'external' : undefined }).catch(() => undefined)}
          />
        </SettingsRow>
        <SettingsRow settingId="browser-zoom" label={text.zoom} description={text.zoomDesc}>
          <Select
            aria-label={text.zoom}
            size="sm"
            selectedKey={String(zoom)}
            onSelectionChange={(key) => {
              const next = Number(key)
              if (!BROWSER_ZOOM_LEVELS.includes(next) || next === zoom) return
              void patchSettings({ browserZoom: next === 1 ? undefined : next }).catch(() => undefined)
            }}
            data-testid="v3-browser-zoom"
          >
            {BROWSER_ZOOM_LEVELS.map((level) => (
              <ListBoxItem key={level} id={String(level)} data-testid={`v3-browser-zoom-${Math.round(level * 100)}`}>
                {`${Math.round(level * 100)}%`}
              </ListBoxItem>
            ))}
          </Select>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={text.dataGroup}>
        <SettingsRow settingId="browser-remote-images" label={text.remoteImages} description={text.remoteImagesDesc}>
          <Button variant="secondary" onPress={() => setSitesOpen(true)} data-testid="v3-browser-remote-images">
            {text.manage}
          </Button>
        </SettingsRow>
        <SettingsRow settingId="browser-login-import" label={text.loginImport} description={loginDescription}>
          <span className="settings-actions" data-testid="v3-browser-login-import">
            <Button
              variant="secondary"
              isPending={login.busy && !login.importId}
              isDisabled={login.busy && !!login.importId}
              onPress={() => void login.importLogin()}
              data-testid="v3-browser-login-chrome"
            >
              {login.importId ? paneText.importCancel : text.loginFromChrome}
            </Button>
            {login.firefoxProfiles.map((profile) => (
              <Button
                key={profile.id}
                variant="secondary"
                isDisabled={login.busy || !!login.importId}
                onPress={() => void login.importFirefox(profile.id)}
                data-testid={`v3-browser-login-firefox-${profile.id}`}
              >
                {text.loginFromFirefox(login.firefoxProfiles.length > 1 ? profile.name : undefined)}
              </Button>
            ))}
          </span>
        </SettingsRow>
        <SettingsRow
          settingId="browser-clear-data"
          label={text.clearData}
          description={clearNote === 'ok' ? text.cleared : clearNote === 'fail' ? <span className="settings-row__desc--error">{text.clearFailed}</span> : text.clearDataDesc}
        >
          <Button variant="danger" isPending={clearing} onPress={() => setConfirmClear(true)} data-testid="v3-browser-clear-data">
            {text.clearDataButton}
          </Button>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={text.userGroup} settingId="browser-user-browser">
        <SettingsRow settingId="browser-user-status" label={text.userStatus} description={text.userStatusDesc}>
          <span data-testid="v3-browser-user-browser" data-count={userBrowser?.connections.length ?? 0}>
            {userBrowser?.connections.length
              ? userBrowser.connections
                  .map((item) => `${item.browser === 'firefox' ? 'Firefox' : item.browser === 'edge' ? 'Edge' : 'Chrome'} ${item.browserVersion.split('.')[0]}${item.trustedInput ? ` · ${text.userTrusted}` : ''}${item.stale ? ` · ${text.userStale}` : ''}`)
                  .join(en ? ', ' : '、')
              : text.userNone}
          </span>
        </SettingsRow>
        <SettingsRow settingId="browser-user-install" label={text.userInstall} description={text.userInstallDesc}>
          <Button variant="secondary" onPress={() => void window.yan.browser.showUserBrowserExtension().catch(() => undefined)} data-testid="v3-browser-user-folder">
            {text.userOpenFolder}
          </Button>
        </SettingsRow>
      </SettingsGroup>

      <AllowedSitesDialog isOpen={sitesOpen} onClose={() => setSitesOpen(false)} />
      <ConfirmDialog
        overlayClassName="settings-confirm-overlay"
        isOpen={confirmClear}
        onOpenChange={setConfirmClear}
        title={text.clearConfirmTitle}
        description={text.clearConfirmBody}
        tone="danger"
        cancelLabel={text.cancel}
        confirmLabel={text.clearConfirm}
        confirmTestId="v3-browser-clear-confirm"
        onConfirm={clearData}
      />
    </section>
  )
}

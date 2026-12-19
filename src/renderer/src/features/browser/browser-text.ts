import { browserViewportPreset, type BrowserViewport } from '../../../../shared/browser-viewport'
import { defineLabels } from '../../i18n/define-labels'
import type { Lang } from '../../i18n'
import type { BrowserLoginImportStatus, BrowserSiteAddResult } from '../../../../shared/ipc'
import type { BrowserLoadFailure } from '../../../../shared/browser-navigation'

function viewportLabel(viewport: BrowserViewport, responsive: string, names: Record<'mobile' | 'tablet' | 'desktop', string>): string {
  const preset = browserViewportPreset(viewport)
  return preset ? `${names[preset.group]} ${preset.width}×${preset.height}` : responsive
}

export type BrowserText = typeof ZH

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0'])

function failureTarget(failure: BrowserLoadFailure): { host: string; port: string; local: boolean } | null {
  try {
    const url = new URL(failure.url)
    const port = url.port || (url.protocol === 'https:' ? '443' : '80')
    return { host: url.host, port, local: LOCAL_HOSTS.has(url.hostname) || /^127\./.test(url.hostname) }
  } catch {
    return null
  }
}

const [ZH, EN] = defineLabels({
  inactive: ['先激活这条会话，才能使用内置浏览器。', 'Activate this session before using the built-in browser.'],
  foreignOwner: ['内置浏览器当前归另一条会话；切回去或在这条会话里重新打开。', 'The built-in browser belongs to another session; switch back or reopen it here.'],
  notOpen: ['内置浏览器还没有打开。', 'The built-in browser is not open.'],
  open: ['打开浏览器', 'Open browser'],
  opening: ['正在打开…', 'Opening…'],
  tabLabel: ['内置浏览器标签页', 'Built-in browser tabs'],
  viewportLabel: ['网页显示区域', 'Web page area'],
  siteAskTitle: ['允许加载远程图片', 'Load remote image'],
  siteAskLead: [(origin: string): string => `这张图片来自 ${origin}。`, (origin: string) => `This image is from ${origin}.`],
  siteAskDetail: ['允许后记住这个站点，可在「设置 › 权限」里管理；不允许只取消本次加载。', 'Allowing remembers this site; manage the list in Settings › Permissions. Denying only cancels this load.'],
  siteAskDeny: ['本次不加载', 'Not now'],
  siteAskAllow: ['允许并记住', 'Allow and remember'],
  sitesTitle: ['远程图片白名单', 'Remote image allowlist'],
  sitesDescription: ['来自这些站点的图片会直接加载，移除后再次加载会重新询问。', 'Images from these sites load directly; removing one makes its images ask again.'],
  sitesAddLabel: ['添加网址', 'Add URL'],
  sitesAddPlaceholder: ['example.com', 'example.com'],
  sitesAdd: ['添加', 'Add'],
  sitesEmpty: ['还没有允许的站点。', 'No allowed sites yet.'],
  sitesRemove: [(label: string): string => `移除 ${label}`, (label: string) => `Remove ${label}`],
  sitesClear: ['全部清除', 'Clear all'],
  sitesDone: ['完成', 'Done'],
  sitesError: [
    (result: BrowserSiteAddResult): string =>
      result === 'invalid'
        ? '请输入有效的网址。'
        : result === 'exists'
          ? '这个站点已经在列表里。'
          : result === 'blocked'
            ? '这个站点受安全限制，不能添加。'
            : '允许列表已达上限，无法添加更多。',
    (result: BrowserSiteAddResult) =>
      result === 'invalid'
        ? 'Enter a valid web address.'
        : result === 'exists'
          ? 'That site is already allowed.'
          : result === 'blocked'
            ? 'This site cannot be added because of safety restrictions.'
            : 'The allow list is full.',
  ],
  sitesLoadError: ['读取允许列表失败。', 'Could not read the allow list.'],
  importLogin: ['一键导入登录态', 'Import sign-ins'],
  importMenuLabel: ['选择导入来源浏览器', 'Choose source browser'],
  importFromChrome: ['Chrome / Edge（通过扩展）', 'Chrome / Edge (via extension)'],
  importFromFirefox: [(profileName?: string): string => (profileName ? `Firefox（${profileName}）` : 'Firefox（直接读取）'), (profileName?: string) => (profileName ? `Firefox (${profileName})` : 'Firefox (direct read)')],
  shotToChat: ['截图发到对话', 'Screenshot to chat'],
  shotFailed: ['截图失败，请等页面加载完再试。', 'Screenshot failed. Wait for the page to load and try again.'],
  shotNoComposer: ['当前没有可用的输入框。', 'No message box is available.'],
  importing: ['正在导入登录态…', 'Importing sign-ins…'],
  importHint: [
    '导入全部网站的登录 Cookie，不含密码。',
    'Imports sign-in cookies for all sites, not passwords.',
  ],
  importWaiting: ['等待来源浏览器连接；首次请按来源页面提示安装扩展。再次点击可取消。', 'Waiting for the source browser. Install the extension there on first use. Click again to cancel.'],
  importCancel: ['取消导入', 'Cancel import'],
  importConfirmTitle: ['导入登录态？', 'Import sign-ins?'],
  importConfirmBody: [
    '导入后，Agent 能以你的身份打开这些网站，包括网银和邮箱。只导入 Cookie，不含密码。',
    'After importing, the agent can open these sites as you, including banking and email. Only cookies are imported, not passwords.',
  ],
  importConfirmAction: ['导入', 'Import'],
  importDismiss: ['关闭提示', 'Dismiss notification'],
  importDone: [
    (copied: number, failed: number, skipped: number): string => `已导入 ${copied} 条 Cookie，失败 ${failed} 条，跳过 ${skipped} 条。刷新网页后检查登录状态；部分网站仍需重新登录。`,
    (copied: number, failed: number, skipped: number) => `Imported ${copied} cookies; ${failed} failed, ${skipped} skipped. Reload and check the website; some sites may require signing in again.`,
  ],
  importFailed: ['登录态导入未完成，请检查来源浏览器的扩展并重试。', 'Import did not complete. Check the source browser extension and try again.'],
  importError: [
    (reason: BrowserLoginImportStatus['error']): string => ({
      connection_failed: '与来源浏览器的连接中断或未收到结果，请重新发起导入。',
      pairing_expired: '本次配对已结束，请重新发起导入。',
      read_failed: '来源浏览器读取 Cookie 失败，请确认扩展已获得全部网站访问权限。',
      invalid_payload: 'Cookie 数据无法解析，请更新砚和导入扩展后重试。',
      import_failed: '未能完成 Cookie 写入，请重新发起导入。'
    })[reason ?? 'import_failed'],
    (reason: BrowserLoginImportStatus['error']) => ({
      connection_failed: 'The source connection was interrupted or no result arrived. Start the import again.',
      pairing_expired: 'This pairing has ended. Start the import again.',
      read_failed: 'The source browser could not read cookies. Check that the extension has access to all websites.',
      invalid_payload: 'Cookie data could not be parsed. Update Inkstone and the import extension, then retry.',
      import_failed: 'Cookie writing did not complete. Start the import again.'
    })[reason ?? 'import_failed'],
  ],
  startAddress: ['搜索或输入网址', 'Search or enter address'],
  viewport: ['视口尺寸', 'Viewport size'],
  viewportName: [
    (viewport: BrowserViewport): string => viewportLabel(viewport, '自适应面板', { mobile: '手机', tablet: '平板', desktop: '桌面' }),
    (viewport: BrowserViewport) => viewportLabel(viewport, 'Fit panel', { mobile: 'Mobile', tablet: 'Tablet', desktop: 'Desktop' }),
  ],
  viewMenu: ['视图', 'View'],
  viewMenuValue: [(name: string): string => `视图：${name}`, (name: string) => `View: ${name}`],
  loadFailureReason: [
    (failure: BrowserLoadFailure): string | null => {
      const target = failureTarget(failure)
      if (!failure.proxyReason || !target) return null
      if (failure.proxyReason === 'connect-failed') return target.local ? `本机 ${target.port} 端口没有服务在监听` : `连不上 ${target.host}`
      if (failure.proxyReason === 'connect-timeout' || failure.proxyReason === 'upstream-timeout') return `连接 ${target.host} 超时`
      return `连接失败（${failure.proxyReason}）`
    },
    (failure: BrowserLoadFailure) => {
      const target = failureTarget(failure)
      if (!failure.proxyReason || !target) return null
      if (failure.proxyReason === 'connect-failed') return target.local ? `nothing is listening on local port ${target.port}` : `could not connect to ${target.host}`
      if (failure.proxyReason === 'connect-timeout' || failure.proxyReason === 'upstream-timeout') return `connection to ${target.host} timed out`
      return `connection failed (${failure.proxyReason})`
    },
  ],
  localServersOther: [(n: number): string => `其他 ${n}`, (n: number) => `Other ${n}`],
  searchEngine: ['搜索引擎', 'Search engine'],
  searchEngineCustom: ['自定义…', 'Custom…'],
  searchEngineCustomLabel: ['搜索网址（%s 代表关键词）', 'Search URL (%s is the query)'],
  searchEngineInvalid: ['需要 http(s) 网址，并包含 %s', 'Use an http(s) URL that contains %s'],
  save: ['保存', 'Save'],
  cancel: ['取消', 'Cancel']
})

export function browserText(lang: Lang): BrowserText {
  return lang === 'en-US' ? EN : ZH
}

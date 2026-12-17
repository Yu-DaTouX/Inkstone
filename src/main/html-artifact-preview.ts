import { protocol, session, type WebContents } from 'electron'
import { join } from 'node:path'
import { YAN_DIR } from './paths'
import { HtmlArtifactPreviewStore } from './html-artifact-preview-store'
import { HTML_ARTIFACT_CSP, HTML_ARTIFACT_SCHEME, htmlArtifactAsset, htmlArtifactToken, withPreviewRuntime } from '../shared/html-artifact-preview'
import { withBundledLibs } from './artifact-libs'
import { pinnedGuardStatus } from './net/pinned-network'
import { REMOTE_CONTROL_SCHEME } from '../shared/remote-control'

// Electron 只认最后一次 registerSchemesAsPrivileged，所有特权协议都要写在这一处
protocol.registerSchemesAsPrivileged([
  { scheme: HTML_ARTIFACT_SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } },
  // 「控制其他电脑」窗口：secure 才有剪贴板和通知；不开 serviceWorkers，网页版的推送在桌面上用不到
  { scheme: REMOTE_CONTROL_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

export const htmlArtifactPreviews = new HtmlArtifactPreviewStore(join(YAN_DIR, 'artifacts'))
const isPreviewUrl = (url: string): boolean => url.startsWith(`${HTML_ARTIFACT_SCHEME}:`)
const sameSnapshotAsset = (url: string, source: string): boolean => {
  const asset = htmlArtifactAsset(url)
  return Boolean(asset) && asset?.token === htmlArtifactToken(source.split('#', 1)[0])
}
const ASSET_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Access-Control-Allow-Origin': '*'
}

export function registerHtmlArtifactProtocol(): void {
  protocol.handle(HTML_ARTIFACT_SCHEME, async (request) => {
    if (request.method === 'GET' && htmlArtifactAsset(request.url)) {
      const asset = await htmlArtifactPreviews.readAsset(request.url)
      return asset
        ? new Response(new Uint8Array(asset.body), { status: 200, headers: { ...ASSET_HEADERS, 'Content-Type': asset.type } })
        : new Response('Not found', { status: 404, headers: ASSET_HEADERS })
    }
    const html = request.method === 'GET' ? htmlArtifactPreviews.read(request.url) : null
    return new Response(html === null ? 'Preview unavailable' : withBundledLibs(withPreviewRuntime(html, htmlArtifactPreviews.readNonce(request.url) ?? '')), {
      status: html === null ? 404 : 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': HTML_ARTIFACT_CSP,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), fullscreen=(), display-capture=(), usb=(), serial=(), payment=()'
      }
    })
  })

  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (/^(?:https?|wss?):/i.test(details.url) && pinnedGuardStatus(session.defaultSession).status !== 'ready') {
      callback({ cancel: true })
      return
    }
    const source = details.frame?.url ?? ''
    if (details.resourceType === 'subFrame') {
      callback({ cancel: htmlArtifactPreviews.read(details.url) === null })
    } else if (isPreviewUrl(source) || isPreviewUrl(details.referrer)) {
      callback({ cancel: !/^(data:|blob:)/.test(details.url) && !sameSnapshotAsset(details.url, isPreviewUrl(source) ? source : details.referrer) })
    } else {
      callback({ cancel: false })
    }
  })
}

export function guardHtmlArtifactFrames(contents: WebContents): void {
  contents.on('did-start-navigation', (event) => {
    if (event.isMainFrame) htmlArtifactPreviews.clear()
  })
  contents.on('render-process-gone', () => htmlArtifactPreviews.clear())
  contents.once('destroyed', () => htmlArtifactPreviews.clear())
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return
    const parentInitiated = event.initiator === contents.mainFrame
    const directChild = event.frame?.parent === contents.mainFrame
    const controlled = htmlArtifactPreviews.read(event.url) !== null
    if (!parentInitiated || !directChild || !controlled) event.preventDefault()
  })
}

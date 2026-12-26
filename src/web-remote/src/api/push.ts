import { fromB64u } from './tunnel'
import { isNativeApp } from './native'
import { isDesktopController } from './desktop'
import type { RemoteClient } from './client'

export async function dismissRemoteNotices(deviceId: string, state: { sessionId: string } | { questions: Set<string> }): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker || isDesktopController()) return
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    if (!registration?.getNotifications) return
    for (const notice of await registration.getNotifications()) {
      const data = notice.data
      if (data?.deviceId !== deviceId) continue
      if ('sessionId' in state) {
        if (data.sessionId === state.sessionId && (data.kind === 'done' || data.kind === 'error')) notice.close()
      } else if (data.kind === 'approval' || data.kind === 'question') {
        const prefix = deviceId + ':' + data.kind + ':'
        if (notice.tag.startsWith(prefix) && !state.questions.has(notice.tag.slice(prefix.length))) notice.close()
      }
    }
  } catch { /* 通知权限可能已关闭。 */ }
}

export type PushSupportState =
  | 'unsupported'
  | 'native-app'
  | 'desktop'
  | 'needs-https'
  | 'needs-ios-homescreen'
  | 'denied'
  | 'ready'
  | 'subscribed'

function isIos(): boolean {
  if (typeof navigator === 'undefined') return false
  return /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
  // 砚主窗口里的面板不用 Service Worker：提醒走砚自己的系统通知
  if (isDesktopController()) return null
  if (!window.isSecureContext) return null
  try {
    return await navigator.serviceWorker.register('./sw.js', { scope: './' })
  } catch {
    return null
  }
}

function matchesKey(sub: PushSubscription, publicKey: string): boolean {
  const actual = sub.options.applicationServerKey
  const expected = fromB64u(publicKey)
  return !!actual && actual.byteLength === expected.length && new Uint8Array(actual).every((b, i) => b === expected[i])
}

export async function getPushSupportState(client?: RemoteClient): Promise<PushSupportState> {
  // 套壳 App 的 WebView 没有 Web Push，原生推送还没接
  if (isNativeApp()) return 'native-app'
  if (isDesktopController()) return 'desktop'
  if (typeof window === 'undefined') return 'unsupported'
  // HTTP 页面里浏览器连 serviceWorker 都不给，先判断这一条，才能告诉人缺的是 HTTPS 而不是浏览器不行
  if (!window.isSecureContext) return 'needs-https'
  if (!('serviceWorker' in navigator)) return 'unsupported'
  if (isIos() && !isStandalonePwa()) return 'needs-ios-homescreen'
  if (!('PushManager' in window) || !('Notification' in window)) return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  const reg = await navigator.serviceWorker.getRegistration('./') ?? await registerServiceWorker()
  if (!reg?.pushManager) return 'unsupported'
  const existing = await reg.pushManager.getSubscription().catch(() => null)
  if (!existing || !client) return 'ready'
  return await ownsSubscription(client, existing) ? 'subscribed' : 'ready'
}

async function ownsSubscription(client: RemoteClient, existing: PushSubscription): Promise<boolean> {
  const { publicKey, endpointHash } = await client.pushRegistration()
  if (!endpointHash || !matchesKey(existing, publicKey)) return false
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(existing.endpoint))
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  return hash === endpointHash
}

export async function enableWebPush(client: RemoteClient): Promise<{ ok: boolean; error?: string }> {
  const state = await getPushSupportState()
  if (state === 'needs-https') return { ok: false, error: '当前为 HTTP 直连，浏览器仅在 HTTPS 下支持后台推送提醒（请使用中继或 Tailscale HTTPS）' }
  if (state === 'needs-ios-homescreen') return { ok: false, error: 'iOS 需先点击 Safari 底部「分享 → 添加到主屏幕」，从主屏幕打开后再开启通知' }
  if (state === 'denied') return { ok: false, error: '通知权限已被浏览器拒绝，请在系统/浏览器站点设置中重新允许通知' }
  if (state === 'desktop') return { ok: false, error: '面板收起或砚在后台时会直接用系统通知提醒，不需要另外开启' }
  if (state === 'native-app') return { ok: false, error: 'App 里的后台提醒还没做，暂时请在手机浏览器里打开网页版开启' }
  if (state === 'unsupported') return { ok: false, error: '当前浏览器不支持 Web Push 通知' }

  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return { ok: false, error: '未获得系统通知权限' }

  const reg = await navigator.serviceWorker.getRegistration('./') ?? await registerServiceWorker()
  if (!reg?.pushManager) return { ok: false, error: 'Service Worker 注册失败' }

  const vapidPublicKey = await client.pushVapidKey()
  const subscriptionBefore = await reg.pushManager.getSubscription()
  if (subscriptionBefore && !matchesKey(subscriptionBefore, vapidPublicKey)) {
    return { ok: false, error: '此浏览器已绑定另一推送密钥，请先在原电脑关闭提醒或在浏览器中重置本站通知权限。' }
  }
  let subscription = subscriptionBefore
  if (!subscription) {
    const keyBytes = fromB64u(vapidPublicKey)
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes.buffer.slice(keyBytes.byteOffset, keyBytes.byteOffset + keyBytes.byteLength) as ArrayBuffer
    })
  }
  const json = subscription.toJSON()
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    return { ok: false, error: '浏览器未返回完整的推送密钥' }
  }
  await client.pushSubscribe({
    endpoint: json.endpoint,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }
  })
  return { ok: true }
}

export async function disableWebPush(client: RemoteClient): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration('./').catch(() => null)
  const existing = await reg?.pushManager?.getSubscription().catch(() => null)
  // 同源下所有配对共用浏览器订阅，远端退订成功不代表它属于这台电脑。
  if (existing && !await ownsSubscription(client, existing)) return
  await client.pushUnsubscribe(existing?.endpoint)
  if (existing) await existing.unsubscribe()
}

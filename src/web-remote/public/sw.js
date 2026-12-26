/* Inkstone Remote PWA Service Worker: shell cache + Web Push */
const CACHE_NAME = 'inkstone-remote-v1'

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(['./', './manifest.webmanifest', './icon.svg'])).catch(() => undefined)
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/remote/')) return

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone()
            caches.open(CACHE_NAME).then((cache) => cache.put('./', copy)).catch(() => undefined)
          }
          return res
        })
        .catch(() => caches.match('./'))
    )
    return
  }

  if (url.pathname.includes('/assets/')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone()
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => undefined)
          }
          return res
        })
      })
    )
  }
})

const activeDevices = new Map()
const answers = new Map()
self.addEventListener('message', event => {
  if (!event.source?.id || event.data?.type !== 'inkstone:active-device') return
  activeDevices.set(event.source.id, event.data.deviceId || '')
  answers.get(event.source.id)?.()
})

// 浏览器会回收空闲的 worker，上面的表随之清空：收到推送时向没有记录的可见页面现问一次
const askDevice = (client) => new Promise(resolve => {
  const done = () => { clearTimeout(timer); answers.delete(client.id); resolve() }
  const timer = setTimeout(done, 1000)
  answers.set(client.id, done)
  client.postMessage({ type: 'inkstone:which-device' })
})

self.addEventListener('push', (event) => {
  let payload = { title: 'Inkstone · 砚', body: '有新动态等待查看', tag: 'inkstone-remote', sessionId: '', kind: 'done' }
  try {
    if (event.data) {
      const parsed = event.data.json()
      if (parsed && typeof parsed === 'object') payload = { ...payload, ...parsed }
    }
  } catch {
    try {
      const text = event.data && event.data.text()
      if (text) payload.body = text
    } catch {}
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
      if (payload.deviceId) await Promise.all(clients.filter(c => c.visibilityState === 'visible' && !activeDevices.has(c.id)).map(askDevice))
      for (const id of activeDevices.keys()) if (!clients.some(c => c.id === id)) activeDevices.delete(id)
      const visible = clients.some(c => c.visibilityState === 'visible' &&
        (!payload.deviceId || activeDevices.get(c.id) === payload.deviceId))
      if (visible) return
      return self.registration.showNotification(payload.title || 'Inkstone · 砚', {
        body: payload.body || '',
        tag: [payload.deviceId, payload.tag || 'inkstone-remote'].filter(Boolean).join(':'),
        icon: './icon.svg',
        badge: './icon.svg',
        renotify: false,
        requireInteraction: payload.kind === 'approval' || payload.kind === 'question',
        data: { deviceId: payload.deviceId || '', sessionId: payload.sessionId || '', kind: payload.kind || '' }
      })
    })
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const sessionId = (event.notification.data && event.notification.data.sessionId) || ''
  const deviceId = event.notification.data?.deviceId || ''
  const target = new URL('./', self.registration.scope)
  if (sessionId) target.searchParams.set('session', sessionId)
  if (deviceId) target.searchParams.set('device', deviceId)
  const targetUrl = target.href

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(self.registration.scope)) {
          if (sessionId || deviceId) client.postMessage({ type: 'inkstone:open-session', sessionId, deviceId })
          if ('focus' in client) return client.focus()
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl)
      return undefined
    })
  )
})

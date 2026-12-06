/* Veerify service worker: Web Push for the installed dashboard (see server/services/push.ts).
 *
 * Deliberately no fetch handler and no caching: the dashboard needs the network for every view,
 * and a cache here would risk serving stale app builds after a deploy. Browsers no longer require
 * a fetch handler to offer installation.
 */

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

function parsePayload(event) {
  if (!event.data) return {}
  try {
    return event.data.json()
  } catch {
    return { body: event.data.text() }
  }
}

self.addEventListener('push', (event) => {
  const data = parsePayload(event)
  const title = data.title || 'Veerify'
  const options = {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    tag: data.tag || undefined,
    data: { link: data.link || '/dashboard' },
    timestamp: Date.now(),
  }

  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, options)
      // Let open dashboards refresh their notification bell right away.
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of windows) client.postMessage({ type: 'veerify:push', notificationType: data.type || null })
    })()
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const link = (event.notification.data && event.notification.data.link) || '/dashboard'
  const target = new URL(link, self.location.origin)
  if (target.origin !== self.location.origin) return

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      // Reuse an open dashboard window when there is one, so tapping doesn't stack new windows.
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue
        await client.focus()
        if ('navigate' in client) {
          client.postMessage({ type: 'veerify:navigate', path: target.pathname + target.search + target.hash })
        }
        return
      }
      await self.clients.openWindow(target.href)
    })()
  )
})

// The browser can rotate a subscription; re-register it so pushes keep arriving.
self.addEventListener('pushsubscriptionchange', (event) => {
  const old = event.oldSubscription
  event.waitUntil(
    (async () => {
      const options = old && old.options
      if (!options || !options.applicationServerKey) return
      const fresh = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: options.applicationServerKey,
      })
      const registered = await fetch('/api/push/subscriptions', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fresh.toJSON()),
      })
      // Keep the old row until the new endpoint is stored, so a failed refresh doesn't drop the device.
      if (registered.ok && old && old.endpoint !== fresh.endpoint) {
        await fetch('/api/push/subscriptions', {
          method: 'DELETE',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: old.endpoint }),
        })
      }
    })()
  )
})

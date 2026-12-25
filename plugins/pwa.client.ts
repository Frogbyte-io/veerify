import { isNativeApp } from '~/lib/native-app'
import { registerServiceWorker } from '~/lib/push-client'
import { PUSH_RECEIVED_EVENT, captureInstallPrompt, pwaInstall } from '~/lib/pwa-events'

/**
 * Installable dashboard: registers the service worker (`public/sw.js`) on the dashboard host only, and
 * relays its messages. Public project sites (workspace subdomains, custom domains) never get it, so a
 * customer's board is not installable as Veerify.
 */
export default defineNuxtPlugin(() => {
  // The server classifies the host per request (server/middleware/subdomain.ts → plugins/subdomain.server.ts);
  // build-time domains in runtimeConfig can still say `localhost` in a prebuilt image.
  if (useState('publicOrgSlug').value || useState('publicProjectSlug').value) return
  // The native app has its own push and needs no installable-app plumbing (`plugins/native-app.client.ts`).
  if (isNativeApp() || !('serviceWorker' in navigator)) return

  window.addEventListener('beforeinstallprompt', captureInstallPrompt)
  window.addEventListener('appinstalled', () => {
    pwaInstall.prompt = null
    pwaInstall.installed = true
  })

  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data as { type?: string; path?: string } | null
    if (!data || typeof data !== 'object') return
    if (data.type === 'veerify:push') {
      window.dispatchEvent(new CustomEvent(PUSH_RECEIVED_EVENT))
    } else if (
      data.type === 'veerify:navigate' &&
      typeof data.path === 'string' &&
      data.path.startsWith('/') &&
      !data.path.startsWith('//')
    ) {
      void navigateTo(data.path)
    }
  })

  // After first paint: the worker is not needed to render anything.
  const register = () => void registerServiceWorker()
  if (document.readyState === 'complete') register()
  else window.addEventListener('load', register, { once: true })
})

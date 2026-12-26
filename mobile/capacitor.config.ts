import type { CapacitorConfig } from '@capacitor/cli'
// The one source of the app version: Gradle's versionName and versionCode read the same file.
import { version } from './package.json'

const url = process.env.VEERIFY_APP_URL || 'https://app.veerify.io'
const { protocol, hostname } = new URL(url)

// http only reaches a dev server on this machine (through `adb reverse`). Only debug builds permit the traffic
// (android/app/src/debug), and Gradle refuses to make a release build with an http URL.
const isLocalHttp = protocol === 'http:' && ['localhost', '127.0.0.1'].includes(hostname)
if (protocol !== 'https:' && !isLocalHttp) {
  throw new Error(`VEERIFY_APP_URL must use https (http is allowed for localhost only), got: ${url}`)
}

const config: CapacitorConfig = {
  appId: 'io.veerify.app',
  appName: 'Veerify',
  webDir: 'www',
  appendUserAgent: `VeerifyAndroid/${version}`,
  server: {
    url,
    // Bundled page shown when the dashboard cannot be loaded.
    errorPath: 'offline.html',
    // Do not add allowNavigation: every other host must open in the browser.
  },
  plugins: {
    PushNotifications: {
      // Also show notifications that arrive while the app is open.
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
}

export default config

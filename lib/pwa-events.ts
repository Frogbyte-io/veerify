import { reactive } from 'vue'

/** Window event fired when the service worker shows a push, so open dashboards refresh right away. */
export const PUSH_RECEIVED_EVENT = 'veerify:push-received'

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

/**
 * Chromium's install prompt, captured by `plugins/pwa.client.ts` (it fires before settings mount).
 * Safari has no such event; there the settings explain Add to Home Screen instead.
 */
export const pwaInstall = reactive<{ prompt: InstallPromptEvent | null; installed: boolean }>({
  prompt: null,
  installed: false,
})

export function captureInstallPrompt(event: Event) {
  event.preventDefault()
  pwaInstall.prompt = event as InstallPromptEvent
}

/** Show the browser's install dialog. Returns true when the user accepted. */
export async function promptInstall(): Promise<boolean> {
  const prompt = pwaInstall.prompt
  if (!prompt) return false
  pwaInstall.prompt = null
  await prompt.prompt()
  const choice = await prompt.userChoice
  if (choice.outcome === 'accepted') pwaInstall.installed = true
  return choice.outcome === 'accepted'
}

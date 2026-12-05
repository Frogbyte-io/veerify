# Mobile app (PWA) and push notifications

The dashboard is an installable Progressive Web App. Installed (or in a supporting browser), it receives
push notifications for the same events as the in-app notification bell: new feedback, comments, status
changes, inbox assignments, SLA breaches and failed replies.

## Setup (operators)

1. Generate a VAPID key pair once: `npx web-push generate-vapid-keys`.
2. Set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (and optionally `VAPID_SUBJECT`, a `mailto:` or `https:` contact;
   defaults to `mailto:$MAIL_FROM`, then `BETTER_AUTH_URL` if it is `https:`, then `mailto:noreply@veerify.com`; set it
   explicitly if neither is a contact you own). Keep the keys stable: rotating them silently breaks every existing device
   subscription until each user enables push again.
3. Serve the dashboard over HTTPS (required for service workers and push; `localhost` works for development).
4. Run `yarn db:migrate` (adds `push_subscription`).

Without the keys everything else works and Settings → Notifications explains push is not configured.

## Using it

- **Android / desktop (Chrome, Edge, Firefox):** Settings → Notifications → _Enable on this device_. Chromium also
  offers _Install app_ there.
- **iPhone / iPad (iOS 16.4+):** Safari → Share → _Add to Home Screen_, open Veerify from the Home Screen, then enable
  push in Settings → Notifications. Apple only allows push for installed web apps.

The per-type toggles and the _In-App Notifications_ switch apply to push as well, plus an account-wide _Push
Notifications_ switch. Signing out or switching accounts tries to remove the device's subscription (best effort, bounded to a few seconds).

## How it works

| Piece                                   | Role                                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| `public/manifest.webmanifest`, `icons/` | Install metadata; linked from `layouts/dashboard.vue` only (public boards aren't apps) |
| `public/sw.js`                          | Service worker: shows pushes, focuses/opens the app on tap. No caching, by design      |
| `plugins/pwa.client.ts`                 | Registers the worker on the dashboard host, relays its messages, captures install      |
| `lib/push-client.ts`                    | Subscribe/unsubscribe, platform detection, app icon badge                              |
| `/api/push/*`                           | Config, device subscriptions (browser session only), test push                         |
| `server/services/push.ts`               | Delivery via `web-push`, called from `createNotification`; prunes 404/410 endpoints    |

Subscription endpoints are limited to known push services (FCM, Mozilla, Apple, WNS) because the server POSTs to them.
Payloads are end-to-end encrypted to the device. Regenerate icons with `node scripts/generate-pwa-icons.mjs`.

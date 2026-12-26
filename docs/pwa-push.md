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

## When enabling fails

Permission can be granted and `pushManager.subscribe()` can still fail: the browser needs its own push service
to hand out an endpoint. `enablePush` (`lib/push-client.ts`) checks the VAPID key's shape (65 bytes starting with `0x04`) before asking for
permission; a key with the right shape that is not a valid P-256 point is still only rejected by the browser. It then maps the
browser's error to a specific message (`classifyPushSubscribeError` in `lib/push-errors.ts`, tests in
`tests/push-errors.test.ts` and `tests/push-client.test.ts`). Errors that may come from stale state get one retry: unsubscribe the old
subscription, unregister the service worker, register it again and subscribe on the new registration.
The browser's raw error is logged to the console as `[push] subscribe failed <code>`.

| Browser error                                                                                         | Usual cause                                                                                                                                                                                    | Retry                     | What the user is told                                                                                   |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------- |
| Firefox `AbortError: Error retrieving push subscription.` / `NetworkError: Push service unreachable.` | Firefox can't reach `push.services.mozilla.com` (firewall, VPN, privacy extension), `dom.push.connection.enabled` is off, a fork with push off (LibreWolf), or stale push state in the profile | Yes                       | Check what blocks Mozilla's push service and the `about:config` switch                                  |
| Brave `Registration failed - push service error` / `- push service not available`                     | Brave ships with Google push services off                                                                                                                                                      | No                        | Turn on _Use Google services for push messaging_ in `brave://settings/privacy` and restart Brave        |
| Chromium `Registration failed - push service not available` / `- push service error`                  | A build without FCM (ungoogled-chromium and similar), or a transient FCM error                                                                                                                 | Only `push service error` | Use Chrome, Edge, Firefox or Safari                                                                     |
| `… could not connect to push server`, `NetworkError` (Brave, Chromium)                                | Network or firewall; also a Chromium build without FCM                                                                                                                                         | Yes                       | Check the connection, firewall, VPN, extensions; Brave and Chromium get the Brave setting / no-FCM hint |
| `… applicationServerKey is not valid` / `Invalid raw ECDSA P-256 public key.`                         | `VAPID_PUBLIC_KEY` is not a 65-byte P-256 key (also caught before subscribing)                                                                                                                 | No                        | An administrator must regenerate the keys                                                               |
| `… a different applicationServerKey already exists`                                                   | Subscription from an older key that the browser kept                                                                                                                                           | Yes                       | Reset this site's notification permission                                                               |
| `no active Service Worker`, `storage error`, `Invalid service worker registration.`                   | Stale or broken service worker registration                                                                                                                                                    | Yes                       | Reload; clear site data if it keeps failing                                                             |
| Safari `NotAllowedError: … only be done from a user gesture.`                                         | Too much async work between the tap and `subscribe()`                                                                                                                                          | No                        | Tap _Enable_ again                                                                                      |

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

## Native app devices (Android)

The Android app (`docs/plans/2026-12-25-android-app.md`) shows the same dashboard but cannot use Web Push. It registers
a Firebase Cloud Messaging (FCM) token (`push_device`, `POST`/`DELETE /api/push/devices`) and `sendPushToUser` delivers
to it alongside the browser subscriptions, with the same preferences, urgency and links. Either transport works without
the other.

Setup: create a Firebase project and a service account that may send FCM messages, set `FCM_PROJECT_ID`,
`FCM_CLIENT_EMAIL` and `FCM_PRIVATE_KEY` (from the account's JSON key; all three or FCM is off) and run
`yarn db:migrate`.

Unlike Web Push, FCM messages are not end-to-end encrypted: Google can read the title, text and link.

A device is deleted when FCM answers `UNREGISTERED`; no other error removes one. In the app, `lib/native-app.ts` owns
the permission prompt, the notification channels (`lib/push-channels.ts`), notification taps and the back button, and
never registers when the build has no Firebase.

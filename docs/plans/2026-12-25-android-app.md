# Android app

An installable Android app, mainly to get better notifications than the installed web app (PWA) can offer. It is a
[Capacitor](https://capacitorjs.com) shell: the screen is the live Veerify dashboard, and the native side adds push,
notification channels, deep links and the back button. An iOS app can reuse most of it later.

## Decisions

- **The shell loads the hosted dashboard** (`server.url`, default `https://app.veerify.io`). The dashboard is
  server-rendered, so it cannot be bundled into the app. Web deploys reach the app without a new app build; a bundled
  page is shown when the server cannot be reached.
- **`mobile/` is its own package** with its own `package.json` and lockfile. Capacitor 9's CLI needs Node 24 while the web
  build runs on 22, and the web image should not carry Android code. The web app only depends on `@capacitor/core`, loaded
  only inside the shell.
- **App id `io.veerify.app`**; debug builds use `io.veerify.app.debug`, so both install side by side. The id cannot
  change after the first Play release.
- **Push goes through Firebase Cloud Messaging** (HTTP v1), next to Web Push in `sendPushToUser`. Preferences, types and
  links are the same for both. Unlike Web Push, FCM messages are not end-to-end encrypted: Google can read the text.
- **The web side owns the logic.** Channels, permission prompts and link handling live in the web app, so they change with
  a deploy instead of a store release. Native code stays small.

## Contract between server, web and shell

| Piece                       | Shape                                                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `push_device`               | `id`, `userId`, `platform` (`android`), `token` (unique), `deviceName`, `appVersion`, `createdAt`                    |
| `GET /api/push/config`      | Adds `native: { android: boolean }` (FCM configured)                                                                 |
| `POST /api/push/devices`    | `{ platform, token, deviceName?, appVersion? }` → `{ id }`; browser session only; 409 when FCM is off                |
| `DELETE /api/push/devices`  | `{ token }` → `{ removed }`                                                                                          |
| `POST /api/push/test`       | Also accepts `deviceToken`                                                                                           |
| FCM message                 | `notification { title, body }`, `data { link, type }`, `android { priority, ttl, notification { channel_id, tag } }` |
| Channels                    | `inbox`, `tasks`, `feedback`, `general` (`lib/push-channels.ts`; the manifest's default is `general`)                |
| Shell plugin `VeerifyShell` | `getInfo()` → `{ pushAvailable, appVersion, build, deviceName }`; `pushAvailable` is false without Firebase          |
| User agent                  | The WebView appends `VeerifyAndroid/<version>`                                                                       |

Without Firebase in the build, `PushNotifications.register()` crashes the app, so the web side never calls it unless
`pushAvailable` is true and the server reports `native.android`.

## Stages

1. **Shell and push** (this stage). `mobile/` project, icon, offline page, back button, tapping a notification opens its
   page, FCM sending, device registration, Settings → Notifications in the app, debug APK in CI. Sign-in with email and
   password; GitHub sign-in is disabled in the app with a note.
2. **Sign-in and files.** GitHub sign-in through a Custom Tab with a one-time handoff back to the app, App Links
   (`assetlinks.json`) so magic links and notification emails open the app, downloads and Android's share sheet.
3. **Rich notifications.** Action buttons (reply, mark done, snooze), grouping per project, clearing a notification on the
   phone when it was read elsewhere.
4. **Play release.** Release signing, app bundle, internal testing track, store listing and data safety form.

## What the operator has to do

- Create a Firebase project, add the Android apps `io.veerify.app` and `io.veerify.app.debug`, and put
  `google-services.json` in `mobile/android/app/` (not committed).
- Create a service account that may send FCM messages and set the `FCM_*` variables on the server.
- For stage 4: a Google Play developer account.

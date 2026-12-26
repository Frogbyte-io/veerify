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
2. **Sign-in and links.** GitHub sign-in through a Custom Tab with a one-time handoff back to the app, and App Links
   (`assetlinks.json`) so magic links and notification emails open the app. Details below. Downloads and Android's share
   sheet follow separately.
3. **Rich notifications.** Action buttons (reply, mark done, snooze), grouping per project, clearing a notification on the
   phone when it was read elsewhere.
4. **Play release.** Release signing, app bundle, internal testing track, store listing and data safety form.

## Stage 2: sign-in and links

### GitHub sign-in

GitHub sign-in cannot run in the WebView: the OAuth state cookie and the session would end up in the browser. So the
browser does the whole sign-in and hands the app a one-time code (PKCE, as in RFC 8252):

1. The app makes a random `verifier`, keeps it with the page to open afterwards in `localStorage` (10 minutes, survives
   the app being killed), and opens `/app-sign-in?challenge=<S256 of verifier>&app=<app id>` in a Custom Tab
   (`VeerifyShell.openSignInTab({ url })`).
2. That page signs in with GitHub if the browser has no Veerify session, then shows **Continue as <name>**. The tap is
   required: it is the user's consent, since another app could claim the same URL scheme and start a sign-in.
3. `POST /api/user/app-sign-in` (browser session only, same origin) `{ challenge, app }` → `{ url }`:
   `<app id>://signed-in?code=<code>`. The code is one-use, lives 2 minutes, is stored hashed in `verification` and is
   bound to the challenge and to the browser's session.
4. The app gets the URL (`appUrlOpen`) and posts `{ code, verifier }` to `POST /api/auth/native-app/sign-in` (a small
   better-auth plugin). It creates a **separate** session, so signing out in one place leaves the other signed in. The new
   session keeps the browser session's `createdAt`: a handoff must not pass for a recent sign-in.

`app` is `io.veerify.app` or `io.veerify.app.debug`, nothing else. A code that arrives when the app has no pending
sign-in is ignored, so nobody can sign the app in to their own account with a link.

### Links

| Piece                              | Shape                                                                                                                                                                                                                                                          |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /.well-known/assetlinks.json` | From `ANDROID_APP_LINKS` (`<app id>=<SHA-256 of the signing certificate>`, comma separated); 404 when unset                                                                                                                                                    |
| Paths that open the app            | `/tasks/…`, `/inbox`, `/feedback`, `/feedback/…`, `/orders`, `/dashboard/status`, `/dashboard/status/…`, `/marketing/mentions`, `/accept-invitation`, `/reset-password`, `/api/auth/magic-link/verify`, `/api/auth/verify-email`, `/api/auth/reset-password/…` |
| `VeerifyShell.getInfo()`           | Adds `signInScheme` (the app id) and `opensLinks` (Android opens this server's links in the app)                                                                                                                                                               |

- Only what emails and notifications link to opens the app. `/dashboard`, `/settings`, `/workspace`, `/app-sign-in`, `/oauth`,
  `/device` and the GitHub callbacks stay in the browser: they are steps of flows whose cookies are there.
- The app opens a link only if it is on the server's own origin; of `/api/…` only the three sign-in paths above.
- The login page offers a magic link in the app only when `opensLinks` is true.
- An older shell reports no `signInScheme`; the GitHub button then stays disabled with its note.

## What the operator has to do

- Create a Firebase project, add the Android apps `io.veerify.app` and `io.veerify.app.debug`, and put
  `google-services.json` in `mobile/android/app/` (not committed).
- Create a service account that may send FCM messages and set the `FCM_*` variables on the server.
- For links: set `ANDROID_APP_LINKS` on the server once the app has a release signing key.
- For stage 4: a Google Play developer account.

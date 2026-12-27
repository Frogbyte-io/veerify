# Android app

The Android app is a small [Capacitor](https://capacitorjs.com) shell in `mobile/`. Its screen is the live Veerify
dashboard, so a web deploy reaches the app without a new app build. The native side adds push notifications, the
notification channel, the back button, the sign-in tab, the links that open the app, an offline page and the app icon. The design and the contract with the web app are
in [`plans/2026-12-25-android-app.md`](plans/2026-12-25-android-app.md).

`mobile/` has its own `package.json` and lockfile and uses npm, not the Yarn setup of the web app.

| Build   | App id                 | Name          | Server                                 |
| ------- | ---------------------- | ------------- | -------------------------------------- |
| Debug   | `io.veerify.app.debug` | Veerify Debug | any https URL, or http on `localhost`  |
| Release | `io.veerify.app`       | Veerify       | https only (the build fails with http) |

## Build and run on Linux

You need Node 24, a JDK 21 and the Android SDK (command line tools are enough; Android Studio is optional). No root
access is needed if both are unpacked in your home directory.

```bash
export JAVA_HOME=$HOME/Android/jdk21 ANDROID_HOME=$HOME/Android/sdk
export PATH=$PATH:$ANDROID_HOME/platform-tools
$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager --licenses   # once

cd mobile
npm ci
npm run build:debug      # android/app/build/outputs/apk/debug/app-debug.apk
npm run install:debug    # build and install on a connected phone or a running emulator
npm run lint             # Android lint
npm run logs             # the app's log lines
```

The scripts run `cap sync` first. It copies `capacitor.config.ts` and `www/` into the Android project, so run it (or a
script that does) after changing either, and before using `./gradlew` directly.

On a phone, turn on Developer options and USB debugging. For an emulator, install a system image, create a virtual device
with `avdmanager`, and start it with `$ANDROID_HOME/emulator/emulator -avd <name>`. Debug builds can be inspected from
desktop Chrome at `chrome://inspect`.

## Use a local dev server

The server URL is baked into the build from `VEERIFY_APP_URL` (default `https://app.veerify.io`). Plain http is only
allowed for `localhost`, which `adb reverse` forwards from the device to your machine:

```bash
yarn dev                                                    # repository root
cd mobile
npm run reverse                                             # adb reverse tcp:3000 tcp:3000
VEERIFY_APP_URL=http://localhost:3000 npm run install:debug
```

`BETTER_AUTH_URL` must be `http://localhost:3000` too, or signing in fails. Run `npm run reverse` again after the device
reconnects. To go back to the hosted server, install again without `VEERIFY_APP_URL`.

## Version

`version` in `mobile/package.json` is the only place to change it. It becomes `versionName`, the `VeerifyAndroid/<version>`
user agent and `versionCode` (`major * 10000 + minor * 100 + patch`, so keep minor and patch below 100).

## Push notifications (Firebase)

Without Firebase the app builds and runs; push is just not offered.

1. Create a Firebase project.
2. Add two Android apps to it: `io.veerify.app` and `io.veerify.app.debug`.
3. Download `google-services.json` (it lists both) to `mobile/android/app/`. It is not committed.
4. Set the `FCM_*` variables on the server (see `.env.example`).
5. Build again.

CI writes the file from the repository secret `GOOGLE_SERVICES_JSON` (the file's content). Without the secret, as in pull
requests from forks, the APK it uploads has no push.

CI signs its APKs with one fixed debug key, from the secret `ANDROID_DEBUG_KEYSTORE` (base64 of a PKCS12 keystore with
Gradle's default debug alias and passwords), so a new APK installs over the last one. Without the secret each APK gets a
one-off key, and the old app has to be uninstalled first. Local builds use your own `~/.android/debug.keystore`, so they
do not install over a CI build either. This key is for test builds only: never use it for a release.

## Sign-in through the browser

GitHub sign-in does not run in the WebView. The web app calls `VeerifyShell.openSignInTab({ url })`, which opens the
server's `/app-sign-in` page (and nothing else) in a Chrome Custom Tab on top of the app, or in the browser if none has
Custom Tabs. The page ends by going to `<app id>://signed-in?code=...`. Android hands that URL to the running app, which
closes the tab, keeps the page it had and gets the URL as Capacitor's `appUrlOpen` event. The scheme is the app id
(`io.veerify.app` or `io.veerify.app.debug`), so debug and release builds do not take each other's sign-ins. If Android
killed the app while the tab was open, the app starts again and the event still arrives.

A link is delivered once: when Android recreates the activity or reopens it from recents, the old link is dropped.

## Links that open the app

The manifest claims these paths of the server the build was made for (`VEERIFY_APP_URL`): `/tasks/...`, `/inbox`,
`/feedback`, `/feedback/...`, `/orders`, `/dashboard/status`, `/dashboard/status/...`, `/marketing/mentions`, `/accept-invitation`, `/reset-password`,
`/api/auth/magic-link/verify`, `/api/auth/verify-email` and `/api/auth/reset-password/...`. A path without `...` matches
exactly, so `/inbox` does not cover `/inbox/contacts` or `/inboxes`. Everything else stays in the browser. The list is in
`mobile/android/app/src/main/AndroidManifest.xml`; a change needs a new app build.

Android opens `https` links in the app once it has verified the server: it fetches
`https://<server>/.well-known/assetlinks.json` when the app is installed, and that file must name the app id and the
certificate the installed APK is signed with. `VeerifyShell.getInfo().opensLinks` says whether it worked.

Set `ANDROID_APP_LINKS` on the server to `<app id>=<SHA-256>`, comma separated. To read the SHA-256:

```bash
$ANDROID_HOME/build-tools/<version>/apksigner verify --print-certs app-release.apk   # of an APK
keytool -list -v -keystore <release keystore> -alias <alias>                         # of a keystore
cd mobile/android && ./gradlew signingReport                                         # of the local builds
```

`apksigner` prints it without colons; the file needs the colon form (`D7:5E:...`), as `keytool` prints it. With Play App
Signing, use the app signing certificate from Play Console, not the upload key.

**Never put a shared or public debug key in `ANDROID_APP_LINKS` on a production server.** Any app signed with that key
could claim the server's links, magic sign-in links included.

### Allow links by hand (debug builds)

A debug build is normally not verified, and a `localhost` server never is. For an `https` server, either:

- on the phone: Settings -> Apps -> Veerify Debug -> Open by default -> Add link, and tick the server's host; or
- with adb:

```bash
adb shell pm set-app-links --package io.veerify.app.debug 1 app.veerify.io   # approve
adb shell pm get-app-links io.veerify.app.debug                              # shows "verified"
adb shell pm set-app-links --package io.veerify.app.debug 0 all              # undo
```

The `pm` commands need Android 12 or newer. For a `localhost` server, open a link in the app with
`adb shell am start -n io.veerify.app.debug/io.veerify.app.MainActivity -a android.intent.action.VIEW -d '<url>'`.

## Icons and splash screen

They are vector drawables in `mobile/android/app/src/main/res/drawable/`, made from the paths in `public/veerify.svg`:
`ic_launcher_foreground` (also the splash icon), `ic_launcher_monochrome` (themed icons) and `ic_stat_veerify`
(notification icon, white only). Change them there if the logo changes, and in `mobile/www/offline.html`.

## Common problems

- **"Can't reach Veerify"**: shown when a page fails to load, including an HTTP error such as 404 or 500. Retry opens
  the start page again. With a dev server, check that it is running and that `npm run reverse` was run.
- **`SDK location not found`**: set `ANDROID_HOME`.
- **`invalid source release: 21`**: `JAVA_HOME` points at an older JDK.
- **A config change has no effect**: run `npm run sync` and build again.
- **Release build says it needs an https URL**: the last sync used a local URL. Run `npm run sync` without
  `VEERIFY_APP_URL`.
- **A link tapped in the app opens in the browser**: intended. Only the server's own host stays in the app, so workspace
  subdomains and custom domains open outside it.
- **A link in an email opens in the browser**: its path is not in the list above, or Android has not verified the server
  (see Links that open the app).

## Releases

Google Play gets a signed app bundle. Play App Signing holds the key that signs what users install; we only hold the
**upload key**, which Google can replace if it is lost.

- The key is `CN=Veerify`, alias `upload`, SHA-256 `15:F0:AB:CA:05:37:A6:C0:58:42:13:0C:6B:7B:54:A7:6C:76:1A:C7:F1:92:31:C3:80:ED:5A:43:0D:87:9C:F7`.
- CI reads it from the GitHub environment `android-release` (secrets `ANDROID_UPLOAD_KEYSTORE`, base64 of the keystore,
  and `ANDROID_UPLOAD_KEYSTORE_PASSWORD`), which only `main` can use.
- Locally, set `VEERIFY_UPLOAD_KEYSTORE` (path) and `VEERIFY_UPLOAD_KEYSTORE_PASSWORD`, then run
  `./gradlew bundleRelease` in `mobile/android`. Without them the build is unsigned.

### Make a release

1. Raise `version` in `mobile/package.json` (and `npm install --package-lock-only`). `versionCode` comes from it, and Play
   refuses a code it has seen before.
2. Merge, then run the **Android release** workflow on `main` and download `veerify-release-bundle`.
3. In Play Console, upload the `.aab` to the internal testing track. Promote it from there when it has been tried.

Most changes need no release: the app shows the server's pages. Release when something under `mobile/` changes.

### The first release

1. Create the app in Play Console (name Veerify, app, free) and accept Play App Signing on the first upload.
2. Internal testing needs no review, privacy policy or completed forms: add up to 100 testers by email and send them the
   link.
3. Copy the **app signing key** SHA-256 (Play Console → App integrity, not the upload key) into `ANDROID_APP_LINKS` as
   `io.veerify.app=<SHA-256>` on the server. Then emailed links open the app.
4. For a public release, fill in the listing, app content and data safety from `mobile/play/listing.md`. Google requires
   a privacy policy, a way to delete an account that is linked in the app and on the web, and a review account.
   A personal developer account created after November 13, 2023 also needs a closed test with 12 testers for 14 days in a row first.

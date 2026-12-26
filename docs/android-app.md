# Android app

The Android app is a small [Capacitor](https://capacitorjs.com) shell in `mobile/`. Its screen is the live Veerify
dashboard, so a web deploy reaches the app without a new app build. The native side adds push notifications, the
notification channel, the back button, an offline page and the app icon. The design and the contract with the web app are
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

CI has no `google-services.json`, so the APK it uploads has no push.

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
- **A link opens in the browser**: intended. Only the server's own host stays in the app, so workspace subdomains and
  custom domains open outside it.

## Releases

Signing, the app bundle and the Play listing are stage 4 of the plan. `./gradlew assembleRelease` currently produces an
unsigned APK.

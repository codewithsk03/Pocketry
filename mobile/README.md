# Mobile Directory

Native mobile wrapper projects for Pocketry.

## Android (`mobile/android/`)
Lightweight Kotlin + Android SDK (API 24–34, zero third-party dependencies, **~802 KB APK**) built automatically via `.github/workflows/build-android-apk.yml`.

- `MainActivity.kt` — Hosts `https://pocketry.netlify.app/` in a hardened `WebView` with file chooser, camera permission handling, and origin-locked `PocketryAndroid` JS bridge.
- `TodaySpendWidgetProvider.kt` — Resizable `2×1` home screen widget displaying today's spend (Green `< ₹200` · Yellow `₹200–₹300` · Red `> ₹300`), Privacy Mode masking, and midnight auto-reset.

### Notes
- Download latest APK from **GitHub Actions → Build Android Home Widget APK → `Pocketry-Widget-APK`**.
- Use **Email + Password** to log in inside the Android WebView wrapper (Google OAuth blocks embedded WebViews with `disallowed_useragent`; Google Sign-In remains active in Chrome/PWA).

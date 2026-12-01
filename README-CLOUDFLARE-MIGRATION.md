# Chutki Rider — Cloudflare Worker + D1 starter

This rebuilt Android module is a clean starter because the GitHub repository did not contain the original `app/` source folder.

## Confirmed Worker configuration
- Base URL: `https://chutki-api.nurhussainpramanik15.workers.dev`
- Login: `POST /api/auth/login` with { "email": "...", "password": "..." }`
- JWT response field: `token`
- Authenticated GET: `/api/auth/me`
- Rider profile: `/api/rider/profile` (returns { success, rider }`)
- Rider orders: `/api/rider/orders` (requires rider role and Admin approval)
- Rider earnings: `/api/rider/earnings` (requires rider role and Admin approval)
- D1 binding in Worker: `DB` ‒ `chutki-production`
- JWT secret is stored as a Worker secret; do not add it to Android.

## Android stack
Java, AndroidX AppCompat 1.6.1, Material 1.12.0, OkHttp 4.12.0, compileSdk 34, minSdk 24, targetSdk 34, Java 17.

## Build
Open this folder in Android Studio. Use JDK 17 and Gradle 8.7, then run `assembleDebug`.

## Scope and limitations
This is not yet the full feature-complete Rider app. It provides email/password JWT login and read-only API fetches for account, profile, orders and earnings. Order status changes, pickup confirmation, live GPS, COD settlement, payout requests, KYC upload and push notifications still require endpoint-by-endpoint integration and UI implementation. Do not treat this starter as production-ready until those are implemented and tested against the deployed Worker.

CHUTKI RIDER APP — CLOUDFLARE MIGRATION PHASE 1 FOUNDATION

Added:
- app/src/main/java/com/example/data/CloudflareRiderApi.kt
- Cloudflare Worker calls for:
  POST /api/auth/login
  GET  /api/rider/profile
  GET  /api/rider/orders
  GET  /api/rider/earnings
  POST /api/rider/verify-pickup
  POST /api/rider/complete-delivery
  POST /api/rider/location
- JWT token persistence encrypted with Android Keystore AES-GCM.
- HTTP calls run on Dispatchers.IO and use 15s connect / 20s read timeouts.
- 401 response clears the local session token.

IMPORTANT LIMITATIONS:
- This is the network/session foundation only. It is not yet wired into FleetViewModel/AuthScreen.
- Existing Firebase authentication and data flows remain unchanged and are intentionally preserved.
- Do not remove Firebase dependencies or google-services.json yet.
- API methods return raw JSONObject so model mapping and UI wiring can be added after verifying exact endpoint response schemas.
- No APK build has been run in this environment (project has no Gradle wrapper and system Gradle is unavailable).
- Existing Worker login token expiry is 2 hours; app must handle 401 by asking rider to sign in again.

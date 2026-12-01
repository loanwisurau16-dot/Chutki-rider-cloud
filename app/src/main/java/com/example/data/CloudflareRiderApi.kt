package com.example.data

import android.content.Context
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Cloudflare Worker API client for Rider App.
 * Does not remove or replace Firebase integrations by itself.
 */
class CloudflareRiderApi(context: Context) {
    private val appContext = context.applicationContext
    private val tokenStore = CloudflareTokenStore(appContext)

    companion object {
        const val BASE_URL = "https://chutki-api.nurhussainpramanik15.workers.dev"
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val READ_TIMEOUT_MS = 20_000
    }

    data class ApiResult(
        val httpCode: Int,
        val body: JSONObject
    ) {
        val success: Boolean get() = body.optBoolean("success", httpCode in 200..299)
    }

    suspend fun login(email: String, password: String): ApiResult {
        // Never leave an older account's token active after a failed account switch.
        tokenStore.clear()
        val result = request(
            method = "POST",
            path = "/api/auth/login",
            body = JSONObject().put("email", email.trim()).put("password", password),
            authenticated = false
        )
        if (!result.success) return result

        val user = result.body.optJSONObject("user")
        val role = user?.optString("role").orEmpty()
        if (!role.equals("rider", ignoreCase = true)) {
            return ApiResult(
                403,
                JSONObject().put("success", false)
                    .put("message", "This account is not registered as a Rider account.")
            )
        }

        val token = result.body.optString("token")
        if (token.isBlank()) {
            return ApiResult(
                502,
                JSONObject().put("success", false)
                    .put("message", "Login server did not return a session token.")
            )
        }
        tokenStore.save(token)
        return result
    }

    /** Validates the stored JWT and returns the authenticated account from /api/auth/me. */
    suspend fun authMe(): ApiResult = request("GET", "/api/auth/me")

    /** Fetches the rider-only profile endpoint. */
    suspend fun me(): ApiResult = request("GET", "/api/rider/profile")

    /** Saves rider details to Cloudflare D1 so the Admin Panel can read them. */
    suspend fun updateRiderProfile(name: String, phone: String, upiId: String, vehicleType: String, vehicleNumber: String = ""): ApiResult = request(
        "PUT", "/api/rider/profile",
        JSONObject().put("name", name.trim())
            .put("phone", phone.filter { it.isDigit() }.takeLast(10))
            .put("upi_id", upiId.trim())
            .put("vehicle_type", vehicleType.trim())
            .put("vehicle_number", vehicleNumber.trim())
    )

    suspend fun assignedOrders(): ApiResult = request("GET", "/api/rider/orders")

    suspend fun earnings(): ApiResult = request("GET", "/api/rider/earnings")

    /** Rider payout history and currently available balance. Amounts are in paise. */
    suspend fun payouts(): ApiResult = request("GET", "/api/rider/payouts")

    suspend fun requestPayout(amountPaise: Long, riderNote: String = ""): ApiResult = request(
        "POST", "/api/rider/payouts",
        JSONObject().put("amount_paise", amountPaise).put("rider_note", riderNote)
    )

    /** Rider COD settlement history and UTR submission. Amounts are in paise. */
    suspend fun codSettlements(): ApiResult = request("GET", "/api/rider/cod-settlements")

    suspend fun submitCodSettlement(
        amountPaise: Long,
        paymentReference: String,
        riderNote: String = ""
    ): ApiResult = request(
        "POST", "/api/rider/cod-settlements",
        JSONObject().put("amount_paise", amountPaise)
            .put("payment_reference", paymentReference.trim())
            .put("rider_note", riderNote)
    )

    suspend fun sosEvents(): ApiResult = request("GET", "/api/rider/sos")

    suspend fun sendSos(
        orderId: String? = null,
        latitude: Double? = null,
        longitude: Double? = null,
        message: String = "Emergency assistance requested"
    ): ApiResult {
        require((latitude == null) == (longitude == null)) {
            "Latitude and longitude must either both be supplied or both be omitted."
        }
        val body = JSONObject().put("message", message)
        if (!orderId.isNullOrBlank()) body.put("order_id", orderId.trim())
        if (latitude != null && longitude != null) {
            body.put("latitude", latitude).put("longitude", longitude)
        }
        return request("POST", "/api/rider/sos", body)
    }

    suspend fun updateOnlineStatus(online: Boolean): ApiResult = request(
        "POST", "/api/rider/status", JSONObject().put("online", online)
    )

    suspend fun ratings(): ApiResult = request("GET", "/api/rider/ratings")

    suspend fun verifyPickup(orderId: String, pickupCode: String): ApiResult = request(
        "POST",
        "/api/rider/verify-pickup",
        JSONObject().put("order_id", orderId).put("pickup_code", pickupCode)
    )

    suspend fun completeDelivery(orderId: String): ApiResult = request(
        "POST",
        "/api/rider/complete-delivery",
        JSONObject().put("order_id", orderId)
    )

    suspend fun updateLocation(latitude: Double, longitude: Double): ApiResult = request(
        "POST",
        "/api/rider/location",
        JSONObject().put("latitude", latitude).put("longitude", longitude)
    )

    suspend fun logout() {
        tokenStore.clear()
    }

    suspend fun hasSession(): Boolean = tokenStore.read().isNotBlank()

    private suspend fun request(
        method: String,
        path: String,
        body: JSONObject? = null,
        authenticated: Boolean = true
    ): ApiResult = withContext(Dispatchers.IO) {
        val connection = (URL(BASE_URL.trimEnd('/') + path).openConnection() as HttpURLConnection)
        try {
            connection.requestMethod = method
            connection.connectTimeout = CONNECT_TIMEOUT_MS
            connection.readTimeout = READ_TIMEOUT_MS
            connection.setRequestProperty("Accept", "application/json")
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
            if (authenticated) {
                val token = tokenStore.read()
                if (token.isBlank()) throw IllegalStateException("Rider session expired. Please sign in again.")
                connection.setRequestProperty("Authorization", "Bearer $token")
            }
            if (body != null) {
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val raw = stream?.use { input ->
                BufferedReader(InputStreamReader(input, Charsets.UTF_8)).readText()
            }.orEmpty()
            val json = try {
                JSONObject(raw)
            } catch (_: Exception) {
                JSONObject().put("success", false).put("message", "Server returned an invalid response.")
            }
            if (code == 401) {
                tokenStore.clear()
            }
            ApiResult(code, json)
        } finally {
            connection.disconnect()
        }
    }
}

/**
 * Stores the JWT encrypted with an Android Keystore AES-GCM key.
 * The key is non-exportable and remains local to this app installation.
 */
private class CloudflareTokenStore(context: Context) {
    private val prefs = context.getSharedPreferences("chutki_cloudflare_session", Context.MODE_PRIVATE)

    companion object {
        private const val KEY_ALIAS = "chutki_rider_jwt_aes_key_v1"
        private const val CIPHER = "AES/GCM/NoPadding"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
    }

    @Synchronized
    fun save(token: String) {
        require(token.isNotBlank()) { "Cannot save an empty token." }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val encrypted = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        val iv = cipher.iv
        prefs.edit()
            .putString("jwt_iv", Base64.encodeToString(iv, Base64.NO_WRAP))
            .putString("jwt_ciphertext", Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .apply()
    }

    @Synchronized
    fun read(): String {
        val ivText = prefs.getString("jwt_iv", null) ?: return ""
        val cipherText = prefs.getString("jwt_ciphertext", null) ?: return ""
        return try {
            val cipher = Cipher.getInstance(CIPHER)
            val iv = Base64.decode(ivText, Base64.NO_WRAP)
            val encrypted = Base64.decode(cipherText, Base64.NO_WRAP)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(encrypted), Charsets.UTF_8)
        } catch (_: Exception) {
            clear()
            ""
        }
    }

    @Synchronized
    fun clear() {
        prefs.edit().remove("jwt_iv").remove("jwt_ciphertext").apply()
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val generator = KeyGenerator.getInstance("AES", "AndroidKeyStore")
        val spec = android.security.keystore.KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or
                android.security.keystore.KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }
}

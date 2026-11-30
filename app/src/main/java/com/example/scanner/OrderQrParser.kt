package com.example.scanner

import java.net.URLDecoder

/**
 * Parsed representation of an Order QR code (Store Pickup or Customer Delivery).
 * Supports JSON payloads, URLs/deep links, delimited key-value strings,
 * plain 4-digit OTP/PIN codes, and plain Order IDs.
 */
data class ParsedOrderQr(
    val raw: String,
    val orderId: String? = null,
    val pickupOtp: String? = null,
    val deliveryPin: String? = null,
    val genericCode: String? = null,
    val type: String? = null
) {
    val bestPickupCode: String?
        get() = pickupOtp ?: genericCode

    val bestDeliveryPin: String?
        get() = deliveryPin ?: genericCode
}

sealed interface QrResolveResult {
    data class Success(
        val code: String,
        val matchedOrderId: String?,
        val summary: String
    ) : QrResolveResult

    data class Error(val message: String) : QrResolveResult
}

object OrderQrParser {

    private val FOUR_DIGIT_EXACT = Regex("^\\d{4}$")
    private val FOUR_DIGIT_CAPTURE = Regex("\\b(\\d{4})\\b")
    private val JSON_PAIR_REGEX = Regex("\"([^\"]+)\"\\s*:\\s*(?:\"((?:\\\\.|[^\"\\\\])*)\"|(-?\\d+(?:\\.\\d+)?|true|false))")

    fun parseRaw(rawValue: String): ParsedOrderQr {
        val trimmed = rawValue.trim()
        if (trimmed.isEmpty()) return ParsedOrderQr(raw = trimmed)

        // 1. Plain 4-digit OTP/PIN
        if (FOUR_DIGIT_EXACT.matches(trimmed)) {
            return ParsedOrderQr(raw = trimmed, genericCode = trimmed)
        }

        // 2. JSON object payload e.g. {"orderId":"-O123","pickupOtp":"4829"}
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
            val jsonParsed = parseJson(trimmed)
            if (jsonParsed.orderId != null || jsonParsed.pickupOtp != null || jsonParsed.deliveryPin != null || jsonParsed.genericCode != null) {
                return jsonParsed
            }
        }

        // 3. URL / Deep link with query parameters e.g. chutki://order?orderId=-O123&otp=4829
        if (trimmed.contains("://") && trimmed.contains("?")) {
            val urlParsed = parseQueryString(trimmed, trimmed.substringAfter("?"))
            if (urlParsed.orderId != null || urlParsed.pickupOtp != null || urlParsed.deliveryPin != null || urlParsed.genericCode != null) {
                return urlParsed
            }
        }

        // 4. Key-value delimited payloads e.g. ORDER:-O123|OTP:4829 or orderId=-O123;pin=7391
        if (trimmed.contains("|") || trimmed.contains(";") || trimmed.contains("&") || trimmed.contains("\n") || trimmed.contains(":")) {
            val kvParsed = parseDelimitedKeyValues(trimmed)
            if (kvParsed.orderId != null || kvParsed.pickupOtp != null || kvParsed.deliveryPin != null || kvParsed.genericCode != null) {
                return kvParsed
            }
        }

        // 5. Order ID + 4-digit code separated by space/dash/slash
        val digitsOnlyMatch = FOUR_DIGIT_CAPTURE.find(trimmed)?.groupValues?.getOrNull(1)
        val cleanedOrderCandidate = trimmed.removePrefix("#").trim()
        val looksLikeOrderId = cleanedOrderCandidate.length in 5..64 &&
            !cleanedOrderCandidate.contains(" ") &&
            (cleanedOrderCandidate.startsWith("-") ||
                cleanedOrderCandidate.startsWith("ORD", ignoreCase = true) ||
                cleanedOrderCandidate.any { it.isLetter() })

        return ParsedOrderQr(
            raw = trimmed,
            orderId = if (looksLikeOrderId) cleanedOrderCandidate else null,
            genericCode = if (!looksLikeOrderId) digitsOnlyMatch else null
        )
    }

    private fun parseJson(raw: String): ParsedOrderQr {
        val params = mutableMapOf<String, String>()
        JSON_PAIR_REGEX.findAll(raw).forEach { match ->
            val key = match.groupValues[1].trim().lowercase()
            val strVal = match.groupValues[2]
            val primVal = match.groupValues[3]
            val value = (if (strVal.isNotEmpty()) strVal.replace("\\\"", "\"") else primVal).trim()
            if (key.isNotEmpty() && value.isNotEmpty()) {
                params[key] = value
            }
        }
        return mapToParsed(raw, params)
    }

    private fun parseQueryString(raw: String, query: String): ParsedOrderQr {
        val params = mutableMapOf<String, String>()
        query.split("&").forEach { part ->
            val idx = part.indexOf('=')
            if (idx > 0) {
                val k = decodeSafe(part.substring(0, idx)).trim().lowercase()
                val v = decodeSafe(part.substring(idx + 1)).trim()
                if (k.isNotEmpty() && v.isNotEmpty()) params[k] = v
            }
        }
        return mapToParsed(raw, params)
    }

    private fun parseDelimitedKeyValues(raw: String): ParsedOrderQr {
        val params = mutableMapOf<String, String>()
        val tokens = raw.split("|", ";", "&", "\n", ",")
        for (token in tokens) {
            val sepIdx = when {
                token.contains("=") -> token.indexOf('=')
                token.contains(":") -> token.indexOf(':')
                else -> -1
            }
            if (sepIdx > 0) {
                val k = token.substring(0, sepIdx).trim().lowercase()
                val v = token.substring(sepIdx + 1).trim()
                if (k.isNotEmpty() && v.isNotEmpty()) params[k] = v
            }
        }
        return mapToParsed(raw, params)
    }

    private fun mapToParsed(raw: String, params: Map<String, String>): ParsedOrderQr {
        fun pick(vararg keys: String): String? =
            keys.firstNotNullOfOrNull { k -> params[k.lowercase()]?.takeIf { it.isNotBlank() } }

        val orderId = pick("orderid", "order_id", "order", "ord", "tripid", "trip_id", "batchgroupid", "id")
            ?.removePrefix("#")
            ?.trim()
        val pickupOtp = extractFourDigits(pick("pickupotp", "pickup_otp", "pickupcode", "pickup_code", "storeotp", "store_otp"))
        val deliveryPin = extractFourDigits(pick("deliveryotp", "delivery_otp", "deliverypin", "delivery_pin", "customerpin", "customer_pin", "pin"))
        val genericCode = extractFourDigits(pick("otp", "code", "verificationcode", "verifycode", "verify"))
        val type = pick("type", "action", "stage", "mode")?.uppercase()

        return ParsedOrderQr(
            raw = raw,
            orderId = orderId,
            pickupOtp = pickupOtp,
            deliveryPin = deliveryPin,
            genericCode = genericCode,
            type = type
        )
    }

    private fun extractFourDigits(candidate: String?): String? {
        if (candidate.isNullOrBlank()) return null
        val digits = candidate.filter { it.isDigit() }
        return if (digits.length == 4) digits else null
    }

    private fun decodeSafe(value: String): String =
        runCatching { URLDecoder.decode(value, "UTF-8") }.getOrDefault(value)

    fun matchesOrderId(scannedId: String?, expectedOrderIds: Collection<String>): Boolean {
        val cleanScanned = scannedId?.removePrefix("#")?.trim().orEmpty()
        if (cleanScanned.isBlank()) return false
        return expectedOrderIds.any { expected ->
            val cleanExpected = expected.removePrefix("#").trim()
            if (cleanExpected.isBlank()) return@any false
            cleanExpected.equals(cleanScanned, ignoreCase = true) ||
                (cleanScanned.length >= 6 && cleanExpected.endsWith(cleanScanned, ignoreCase = true)) ||
                (cleanExpected.length >= 6 && cleanScanned.endsWith(cleanExpected, ignoreCase = true))
        }
    }

    fun resolveForPickup(
        rawValue: String,
        expectedOrderId: String,
        fallbackDisplayPickupCode: String?
    ): QrResolveResult {
        val parsed = parseRaw(rawValue)
        if (parsed.raw.isBlank()) {
            return QrResolveResult.Error("Empty QR code scanned. Please align the store order QR inside the box.")
        }

        if (parsed.type == "DELIVERY") {
            return QrResolveResult.Error("This is a Customer Delivery QR. Please scan the Store Pickup QR code.")
        }

        val hasOrderId = !parsed.orderId.isNullOrBlank()
        if (hasOrderId && !matchesOrderId(parsed.orderId, listOf(expectedOrderId))) {
            return QrResolveResult.Error(
                "Wrong Order QR! Scanned #${parsed.orderId!!.takeLast(6)} does not match Order #${expectedOrderId.takeLast(6)}."
            )
        }

        val code = parsed.bestPickupCode ?: if (hasOrderId && !fallbackDisplayPickupCode.isNullOrBlank()) {
            extractFourDigits(fallbackDisplayPickupCode)
        } else {
            null
        }

        if (code.isNullOrBlank()) {
            return QrResolveResult.Error("No valid 4-digit Store Pickup Code found in this QR. Try scanning the store receipt QR or enter OTP manually.")
        }

        return QrResolveResult.Success(
            code = code,
            matchedOrderId = if (hasOrderId) expectedOrderId else null,
            summary = "Store Pickup QR verified (#${expectedOrderId.takeLast(6)})"
        )
    }

    fun resolveForDelivery(
        rawValue: String,
        expectedOrderIds: List<String>,
        tripId: String
    ): QrResolveResult {
        val parsed = parseRaw(rawValue)
        if (parsed.raw.isBlank()) {
            return QrResolveResult.Error("Empty QR code scanned. Please align the customer's Order QR inside the box.")
        }

        if (parsed.type == "PICKUP") {
            return QrResolveResult.Error("This is a Store Pickup QR. Please scan the Customer's Delivery QR code.")
        }

        val allowedIds = (expectedOrderIds + tripId).filter { it.isNotBlank() }.distinct()
        val hasOrderId = !parsed.orderId.isNullOrBlank()
        if (hasOrderId && allowedIds.isNotEmpty() && !matchesOrderId(parsed.orderId, allowedIds)) {
            return QrResolveResult.Error(
                "Wrong Order QR! Scanned #${parsed.orderId!!.takeLast(6)} does not match Trip #${tripId.takeLast(6)}."
            )
        }

        val pin = parsed.bestDeliveryPin
        if (pin.isNullOrBlank()) {
            return QrResolveResult.Error("No valid 4-digit Customer Delivery PIN found in this QR. Ask customer for their Order QR or 4-digit PIN.")
        }

        return QrResolveResult.Success(
            code = pin,
            matchedOrderId = parsed.orderId,
            summary = "Customer Order QR scanned • PIN $pin"
        )
    }
}

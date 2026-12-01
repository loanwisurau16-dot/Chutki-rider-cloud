package com.example.data

import org.json.JSONObject

/**
 * Maps the deployed Cloudflare GET /api/rider/profile response into the
 * existing RiderProfile model. Fields not returned by the API remain at
 * their model defaults; this mapper does not invent KYC/agreement data.
 */
object CloudflareRiderProfileMapper {

    fun fromApiResponse(response: JSONObject): RiderProfile? {
        if (!response.optBoolean("success", false)) return null
        val rider = response.optJSONObject("rider") ?: return null

        val kyc = RiderKycInfo(
            kycStatus = rider.optString("kyc_status").takeUnless { it == "null" }.orEmpty(),
            idDocumentPhoto = rider.optString("kyc_document_key").takeUnless { it == "null" }.orEmpty()
        )

        return RiderProfile(
            uid = rider.optString("id").takeUnless { it == "null" }.orEmpty(),
            name = rider.optString("name").takeUnless { it == "null" }.orEmpty(),
            email = rider.optString("email").takeUnless { it == "null" }.orEmpty(),
            phone = rider.optString("phone").takeUnless { it == "null" }.orEmpty(),
            upiId = rider.optString("upi_id").takeUnless { it == "null" }.orEmpty(),
            vehicle = listOf(
                rider.optString("vehicle_type").takeUnless { it == "null" }.orEmpty(),
                rider.optString("vehicle_number").takeUnless { it == "null" }.orEmpty()
            ).filter { it.isNotBlank() }.joinToString(" "),
            approved = rider.optBooleanCompat("approved"),
            online = rider.optBooleanCompat("online"),
            suspended = rider.optBooleanCompat("suspended"),
            adminNote = rider.optString("admin_note").takeUnless { it == "null" }.orEmpty(),
            ratingAvg = rider.optDouble("rating_avg", 5.0),
            ratingCount = rider.optInt("rating_count", 0),
            lat = rider.optNullableDouble("current_latitude"),
            lng = rider.optNullableDouble("current_longitude"),
            kyc = kyc
        )
    }

    private fun JSONObject.optBooleanCompat(key: String): Boolean {
        if (!has(key) || isNull(key)) return false
        return when (val value = opt(key)) {
            is Boolean -> value
            is Number -> value.toInt() != 0
            is String -> value.equals("true", true) || value == "1"
            else -> false
        }
    }

    private fun JSONObject.optNullableDouble(key: String): Double? {
        if (!has(key) || isNull(key)) return null
        val value = optDouble(key, Double.NaN)
        return value.takeIf { it.isFinite() }
    }
}

package com.chutki.rider;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONObject;
import java.io.IOException;
import okhttp3.*;

public final class ApiClient {
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");
    private static final String PREFS = "chutki_session";
    private final OkHttpClient http = new OkHttpClient();
    private final Context context;

    public ApiClient(Context context) {
        this.context = context.getApplicationContext();
    }

    public String token() {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("jwt", "");
    }

    public void saveToken(String jwt) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("jwt", jwt).apply();
    }

    public void clearSession() {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply();
    }

    public JSONObject request(String method, String path, JSONObject body) throws IOException {
        String base = BuildConfig.API_BASE_URL;
        if (base == null || base.trim().isEmpty() || base.contains("YOUR-WORKER")) {
            throw new IOException("API_BASE_URL configure karna baaki hai.");
        }

        RequestBody requestBody = body == null ? null : RequestBody.create(body.toString(), JSON);
        Request.Builder builder = new Request.Builder()
                .url(base.replaceAll("/+$", "") + path)
                .header("Accept", "application/json");

        String jwt = token();
        if (!jwt.isEmpty()) builder.header("Authorization", "Bearer " + jwt);

        if ("GET".equals(method)) builder.get();
        else if ("DELETE".equals(method)) builder.delete();
        else builder.method(method, requestBody);

        try (Response response = http.newCall(builder.build()).execute()) {
            String raw = response.body() == null ? "{}" : response.body().string();
            JSONObject json;
            try {
                json = new JSONObject(raw);
            } catch (Exception ignored) {
                json = new JSONObject().put("raw", raw);
            }

            if (!response.isSuccessful()) {
                String message = json.optString("error",
                        json.optString("message", "HTTP " + response.code()));
                throw new IOException(message);
            }
            return json;
        }
    }
}

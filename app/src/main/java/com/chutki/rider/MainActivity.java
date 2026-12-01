package com.chutki.rider;

import android.os.Bundle;
import android.view.Gravity;
import android.widget.*;
import androidx.appcompat.app.AppCompatActivity;
import org.json.JSONObject;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends AppCompatActivity {
    private ApiClient api;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private LinearLayout root;
    private TextView status;
    private EditText email, password;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        api = new ApiClient(this);
        new AutoUpdateManager(this).checkAndPrompt();
        if (!api.token().isEmpty()) loadDashboard(); else showLogin();
    }

    private void baseScreen(String heading) {
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(24, 28, 24, 24);
        root.setBackgroundColor(0xFFFAF8F2);
        TextView title = new TextView(this);
        title.setText(heading);
        title.setTextSize(25);
        title.setTextColor(0xFF1F2933);
        title.setGravity(Gravity.CENTER_VERTICAL);
        root.addView(title, new LinearLayout.LayoutParams(-1, 60));
        status = new TextView(this);
        status.setTextColor(0xFF555555);
        root.addView(status);
        setContentView(root);
    }

    private void showLogin() {
        baseScreen("Chutki Rider Login");
        email = new EditText(this);
        email.setHint("Registered email address");
        email.setInputType(33);
        root.addView(email);
        password = new EditText(this);
        password.setHint("Password");
        password.setInputType(129);
        root.addView(password);
        Button login = new Button(this);
        login.setText("Login");
        root.addView(login);
        login.setOnClickListener(v -> {
            login.setEnabled(false);
            status.setText("Cloudflare Worker se login ho raha hai...");
            io.execute(() -> {
                try {
                    JSONObject body = new JSONObject()
                        .put("email", email.getText().toString().trim())
                        .put("password", password.getText().toString());
                    JSONObject result = api.request("POST", "/api/auth/login", body);
                    String jwt = result.optString("token", "");
                    if (jwt.isEmpty()) throw new Exception(result.optString("message", "Worker response mein JWT token nahi mila."));
                    api.saveToken(jwt);
                    runOnUiThread(this::loadDashboard);
                } catch (Exception e) {
                    runOnUiThread(() -> {
                        status.setText(e.getMessage());
                        login.setEnabled(true);
                    });
                }
            });
        });
        status.setText("Login contract Worker ke email + password API ke saath match karta hai.");
    }

    private void loadDashboard() {
        baseScreen("Chutki Rider Dashboard");
        TextView data = new TextView(this);
        data.setTextSize(14);
        data.setTextColor(0xFF1F2933);
        root.addView(data, new LinearLayout.LayoutParams(-1, 0, 1));
        Button refresh = new Button(this);
        refresh.setText("Refresh Data");
        Button logout = new Button(this);
        logout.setText("Logout");
        root.addView(refresh);
        root.addView(logout);
        refresh.setOnClickListener(v -> fetchDashboard(data));
        logout.setOnClickListener(v -> {
            api.clearSession();
            showLogin();
        });
        fetchDashboard(data);
    }

    private void fetchDashboard(TextView data) {
        status.setText("Worker + D1 se data load ho raha hai...");
        io.execute(() -> {
            StringBuilder out = new StringBuilder();
            boolean unauthorized = false;
            String[] paths = {"/api/auth/me", "/api/rider/profile", "/api/rider/orders", "/api/rider/earnings"};
            String[] labels = {"ACCOUNT", "RIDER PROFILE", "ORDERS", "EARNINGS"};
            for (int i = 0; i < paths.length; i++) {
                try {
                    JSONObject json = api.request("GET", paths[i], null);
                    out.append("\n\n--- ").append(labels[i]).append(" ---\n");
                    if (i == 1 && json.has("rider")) out.append(json.getJSONObject("rider").toString(2));
                    else if (i == 2 && json.has("orders")) out.append(json.getJSONArray("orders").toString(2));
                    else if (i == 3 && json.has("earnings")) out.append(json.getJSONArray("earnings").toString(2));
                    else out.append(json.toString(2));
                } catch (Exception e) {
                    String message = e.getMessage() == null ? "Request failed" : e.getMessage();
                    out.append("\n\n--- ").append(labels[i]).append(" ---\n").append(message);
                    String lower = message.toLowerCase();
                    if (lower.contains("401") || lower.contains("unauthorized") || lower.contains("invalid token")) unauthorized = true;
                }
            }
            final boolean authFailed = unauthorized;
            final String rendered = out.toString();
            runOnUiThread(() -> {
                data.setText(rendered);
                status.setText(authFailed
                    ? "Session invalid/expired. Dobara login karo."
                    : "API responses aa gaye. Orders/Earnings ke liye Rider approval zaroori hai.");
                if (authFailed) api.clearSession();
            });
        });
    }

    @Override protected void onDestroy() {
        super.onDestroy();
        io.shutdown();
    }
}

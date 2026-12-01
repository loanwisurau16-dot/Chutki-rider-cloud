package com.chutki.rider;

import android.app.DownloadManager;
import android.content.*;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import androidx.appcompat.app.AlertDialog;
import androidx.core.content.FileProvider;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import org.json.JSONObject;
import java.io.IOException;
import java.util.concurrent.TimeUnit;

public final class AutoUpdateManager {
    private static final String RELEASE_API =
        "https://api.github.com/repos/loanwisurau16-dot/Chutki-rider-cloud/releases/tags/rider-latest";
    private final MainActivity activity;
    private final OkHttpClient http = new OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build();

    public AutoUpdateManager(MainActivity activity) { this.activity = activity; }

    public void checkAndPrompt() {
        new Thread(() -> {
            try {
                Request request = new Request.Builder().url(RELEASE_API)
                    .header("Accept", "application/vnd.github+json")
                    .header("X-GitHub-Api-Version", "2022-11-28").build();
                try (okhttp3.Response response = http.newCall(request).execute()) {
                    if (!response.isSuccessful() || response.body() == null) return;
                    JSONObject release = new JSONObject(response.body().string());
                    String body = release.optString("body", "");
                    int remoteCode = parseVersionCode(body);
                    if (remoteCode <= BuildConfig.VERSION_CODE) return;
                    String apkUrl = null;
                    for (int i = 0; i < release.optJSONArray("assets").length(); i++) {
                        JSONObject asset = release.getJSONArray("assets").getJSONObject(i);
                        if (asset.optString("name").equals("chutki-rider-update.apk")) {
                            apkUrl = asset.optString("browser_download_url"); break;
                        }
                    }
                    if (apkUrl == null || apkUrl.isEmpty()) return;
                    final String url = apkUrl;
                    activity.runOnUiThread(() -> new AlertDialog.Builder(activity)
                        .setTitle("Chutki Rider update available")
                        .setMessage("New version " + remoteCode + " available. Download and install now?")
                        .setNegativeButton("Later", null)
                        .setPositiveButton("Update", (d, w) -> download(url)).show());
                }
            } catch (Exception ignored) { }
        }).start();
    }

    private int parseVersionCode(String body) {
        try {
            for (String line : body.split("\\n")) {
                if (line.trim().startsWith("versionCode="))
                    return Integer.parseInt(line.trim().substring("versionCode=".length()));
            }
        } catch (Exception ignored) { }
        return 0;
    }

    private void download(String url) {
        try {
            DownloadManager dm = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url))
                .setTitle("Chutki Rider update")
                .setDescription("Downloading latest version")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalFilesDir(activity, Environment.DIRECTORY_DOWNLOADS, "chutki-rider-update.apk");
            long id = dm.enqueue(request);
            BroadcastReceiver receiver = new BroadcastReceiver() {
                @Override public void onReceive(Context context, Intent intent) {
                    if (intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1) != id) return;
                    try {
                        Uri uri = dm.getUriForDownloadedFile(id);
                        if (uri == null) throw new IOException("APK download failed");
                        Intent install = new Intent(Intent.ACTION_VIEW);
                        Uri contentUri = FileProvider.getUriForFile(activity,
                            activity.getPackageName() + ".fileprovider",
                            new java.io.File(activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "chutki-rider-update.apk"));
                        install.setDataAndType(contentUri, "application/vnd.android.package-archive");
                        install.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        activity.startActivity(install);
                    } catch (Exception e) {
                        new AlertDialog.Builder(activity).setMessage("Install open nahi hua: " + e.getMessage()).setPositiveButton("OK", null).show();
                    } finally {
                        try { activity.unregisterReceiver(this); } catch (Exception ignored) { }
                    }
                }
            };
            if (Build.VERSION.SDK_INT >= 33) activity.registerReceiver(receiver,
                new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE), Context.RECEIVER_NOT_EXPORTED);
            else activity.registerReceiver(receiver, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE));
        } catch (Exception e) {
            new AlertDialog.Builder(activity).setMessage("Update download start nahi hua: " + e.getMessage()).setPositiveButton("OK", null).show();
        }
    }
}

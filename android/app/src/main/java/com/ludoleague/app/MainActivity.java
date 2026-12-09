package com.ludoleague.app;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.Manifest;
import android.content.pm.PackageManager;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.provider.Settings;
import org.json.JSONObject;
import android.webkit.WebChromeClient;
import java.util.ArrayList;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.ValueCallback;
import android.webkit.WebViewClient;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import java.io.File;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.fragment.app.FragmentActivity;
import androidx.webkit.WebViewAssetLoader;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * Ludo League Android shell.
 *
 * Loads the Ludo League server (online play, accounts, wallet). When the server
 * can't be reached — or none is configured yet — it falls back to the web client
 * bundled inside the APK, which runs offline games vs the computer.
 */
public class MainActivity extends FragmentActivity {
    private FingerprintVault vault;
    private long stoppedAt = 0;      // when the app last went to the background
    private boolean skipLock = false; // photo picker / camera also leave the app briefly
    private static final int REQ_FILE = 4711;
    private static final int REQ_MEDIA = 4712;
    private PermissionRequest pendingMedia;
    private static final int REQ_PERM = 4713;
    private static final int REQ_CAM_FILE = 4714;
    private String pendingPermKind;
    private String pendingGeoOrigin;
    private GeolocationPermissions.Callback pendingGeo;
    private ValueCallback<Uri[]> pendingChooserCb;
    private WebChromeClient.FileChooserParams pendingChooserParams;

    /** Permission groups the page can ask for: mic, camera, location, storage. */
    private String[] permsFor(String kind) {
        switch (kind) {
            case "mic": return new String[] { Manifest.permission.RECORD_AUDIO };
            case "camera": return new String[] { Manifest.permission.CAMERA };
            case "location": return new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION };
            case "storage":
                return Build.VERSION.SDK_INT >= 33
                        ? new String[] { Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.READ_MEDIA_AUDIO }
                        : new String[] { Manifest.permission.READ_EXTERNAL_STORAGE };
            default: return new String[0];
        }
    }

    private boolean hasPerm(String kind) {
        String[] ps = permsFor(kind);
        if (ps.length == 0) return false;
        if (kind.equals("location")) {
            for (String p : ps) if (checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED) return true;
            return false;
        }
        for (String p : ps) if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) return false;
        return true;
    }

    private void jsPerm(String kind, boolean ok) {
        if (web != null) web.evaluateJavascript("window.__llPerm&&window.__llPerm('" + kind + "'," + ok + ")", null);
    }

    private void askPerm(String kind) {
        if (hasPerm(kind)) { jsPerm(kind, true); return; }
        String[] ps = permsFor(kind);
        if (ps.length == 0) { jsPerm(kind, false); return; }
        pendingPermKind = kind;
        skipLock = true;
        requestPermissions(ps, REQ_PERM);
    }
    private ValueCallback<Uri[]> filePathCallback;
    private Uri cameraUri;

    private Intent cameraIntent() {
        try {
            File dir = new File(getCacheDir(), "photos");
            if (!dir.exists() && !dir.mkdirs()) return null;
            File f = File.createTempFile("camera_", ".jpg", dir);
            cameraUri = FileProvider.getUriForFile(this, getPackageName() + ".files", f);
            Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            i.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
            i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            return i;
        } catch (Exception e) {
            cameraUri = null;
            return null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == REQ_PERM) {
            skipLock = false;
            stoppedAt = 0;
            String kind = pendingPermKind;
            pendingPermKind = null;
            boolean granted = kind != null && hasPerm(kind);
            if (pendingGeo != null) { pendingGeo.invoke(pendingGeoOrigin, granted, false); pendingGeo = null; }
            if (kind != null) jsPerm(kind, granted);
            return;
        }
        if (requestCode == REQ_CAM_FILE) {
            skipLock = false;
            stoppedAt = 0;
            ValueCallback<Uri[]> cb = pendingChooserCb;
            WebChromeClient.FileChooserParams params = pendingChooserParams;
            pendingChooserCb = null;
            pendingChooserParams = null;
            if (cb != null) launchChooser(cb, params, hasPerm("camera"));
            return;
        }
        if (requestCode != REQ_MEDIA) return;
        skipLock = false;
        stoppedAt = 0;
        PermissionRequest req = pendingMedia;
        pendingMedia = null;
        if (req == null) return;
        boolean ok = results.length > 0;
        for (int r : results) if (r != PackageManager.PERMISSION_GRANTED) ok = false;
        if (ok) req.grant(req.getResources()); else req.deny();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            skipLock = false;
            stoppedAt = 0;
            Uri[] result = null;
            if (resultCode == RESULT_OK) {
                if (data != null && data.getData() != null) result = new Uri[] { data.getData() };
                else if (cameraUri != null) result = new Uri[] { cameraUri };
            }
            if (filePathCallback != null) filePathCallback.onReceiveValue(result);
            filePathCallback = null;
            cameraUri = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }


    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String LOCAL_URL = "https://" + ASSET_HOST + "/index.html";
    private static final String PREFS = "ludo_league";
    private static final String KEY_FULLSCREEN = "fullscreen";

    private WebView web;
    private WebViewAssetLoader assetLoader;
    private SharedPreferences prefs;
    private boolean showingLocal = false;
    /** Free hosts sleep when idle and take up to ~60 s to wake: retry before giving up to offline mode. */
    private int wakeAttempts = 0;
    private static final int MAX_WAKE_ATTEMPTS = 18;      // 18 × 5 s ≈ 90 s

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#121212"));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#121212"));
        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        applyInsets(root);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            getWindow().getAttributes().layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        applyFullscreen();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " LudoLeagueApp/" + BuildConfig.VERSION_NAME);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, true);

        assetLoader = new WebViewAssetLoader.Builder()
                .setDomain(ASSET_HOST)
                .addPathHandler("/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        web.addJavascriptInterface(new Bridge(), "LudoApp");
        web.setWebChromeClient(new WebChromeClient() {
            // Voice and video notes in chat: ask Android for the microphone / camera, then let the page record.
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    ArrayList<String> need = new ArrayList<>();
                    for (String r : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.RECORD_AUDIO);
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.CAMERA);
                    }
                    if (need.isEmpty()) { request.grant(request.getResources()); return; }
                    if (pendingMedia != null) pendingMedia.deny();
                    pendingMedia = request;
                    skipLock = true;
                    requestPermissions(need.toArray(new String[0]), REQ_MEDIA);
                });
            }

            // Photos / videos / audio / files from the chat and the profile picture: gallery, file picker, or the camera.
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                boolean wantsCamera = params != null && params.isCaptureEnabled();
                if (wantsCamera && !hasPerm("camera")) {
                    // The camera app needs our CAMERA permission because the manifest declares it.
                    if (pendingChooserCb != null) pendingChooserCb.onReceiveValue(null);
                    pendingChooserCb = callback;
                    pendingChooserParams = params;
                    skipLock = true;
                    requestPermissions(new String[] { Manifest.permission.CAMERA }, REQ_CAM_FILE);
                    return true;
                }
                return launchChooser(callback, params, wantsCamera);
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                runOnUiThread(() -> {
                    if (hasPerm("location")) { callback.invoke(origin, true, false); return; }
                    if (pendingGeo != null) pendingGeo.invoke(pendingGeoOrigin, false, false);
                    pendingGeo = callback;
                    pendingGeoOrigin = origin;
                    askPerm("location");
                });
            }
        });
        web.setWebViewClient(new Client());

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            loadStart();
        }
    }

    private boolean launchChooser(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params, boolean camera) {
        filePathCallback = callback;
        skipLock = true;
        cameraUri = null;
        Intent intent = null;
        if (camera) intent = cameraIntent();
        if (intent == null) {
            String[] types = params != null ? params.getAcceptTypes() : new String[0];
            ArrayList<String> mimes = new ArrayList<>();
            for (String t : types) {
                if (t == null) continue;
                for (String one : t.split(",")) { one = one.trim(); if (one.contains("/")) mimes.add(one); }
            }
            intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            if (mimes.size() > 1) {
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
            } else {
                intent.setType(mimes.isEmpty() ? "*/*" : mimes.get(0));
            }
        }
        try {
            startActivityForResult(intent, REQ_FILE);
        } catch (ActivityNotFoundException e) {
            filePathCallback = null;
            skipLock = false;
            callback.onReceiveValue(null);
            return false;
        }
        return true;
    }

    /** Keep content clear of the status bar, navigation bar, notch and keyboard (edge-to-edge on Android 15). */
    private void applyInsets(View root) {
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
            } else {
                v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets;
        });
    }

    private boolean isFullscreen() { return prefs.getBoolean(KEY_FULLSCREEN, true); }

    /** Immersive full screen: status + navigation bars hidden, swipe from an edge to show them briefly. */
    @SuppressWarnings("deprecation")
    private void applyFullscreen() {
        boolean on = isFullscreen();
        View decor = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            if (on) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            } else {
                c.show(WindowInsets.Type.systemBars());
            }
        } else {
            int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN;
            if (on) flags |= View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_FULLSCREEN;
            decor.setSystemUiVisibility(flags);
        }
        decor.requestApplyInsets();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyFullscreen();
    }

    private String serverUrl() {
        // The address is fixed at build time and never shown or editable inside the app.
        String u = BuildConfig.SERVER_URL;
        if (u == null) return "";
        u = u.trim();
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        return u;
    }

    private void loadStart() {
        String server = serverUrl();
        if (server.isEmpty()) {
            loadLocal();
        } else {
            showingLocal = false;
            wakeAttempts = 0;
            web.loadUrl(server + "/");
        }
    }

    private void loadLocal() {
        showingLocal = true;
        web.loadUrl(LOCAL_URL);
    }

    private boolean isServerHost(Uri uri) {
        String server = serverUrl();
        if (server.isEmpty() || uri.getHost() == null) return false;
        return uri.getHost().equalsIgnoreCase(Uri.parse(server).getHost());
    }

    private class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (ASSET_HOST.equals(uri.getHost())) {
                String path = uri.getPath() == null ? "/" : uri.getPath();
                if (path.startsWith("/api/") || path.equals("/ws")) {
                    // Bundled offline client: there is no server here → the app switches to offline mode.
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-store");
                    return new WebResourceResponse("application/json", "utf-8", 503, "Offline", headers,
                            new ByteArrayInputStream("{\"error\":\"offline\"}".getBytes(StandardCharsets.UTF_8)));
                }
                return assetLoader.shouldInterceptRequest(uri);
            }
            return null;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (ASSET_HOST.equals(uri.getHost()) || isServerHost(uri)) return false;
            // WhatsApp, email, phone and other external links open outside the app.
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (ActivityNotFoundException ignored) {
                Toast.makeText(MainActivity.this, "No app can open this link", Toast.LENGTH_SHORT).show();
            }
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame() && !showingLocal) fallBackOffline();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame() && !showingLocal && response.getStatusCode() >= 500) fallBackOffline();
        }
    }

    private void fallBackOffline() {
        if (wakeAttempts < MAX_WAKE_ATTEMPTS && !serverUrl().isEmpty()) {
            wakeAttempts++;
            showWakingPage(serverUrl() + "/", wakeAttempts);
            return;
        }
        Toast.makeText(this, "Couldn't connect right now — try again in a moment", Toast.LENGTH_LONG).show();
        loadLocal();
    }

    /** Branded "waking up" screen that re-opens the server every 5 seconds (no network needed to show it). */
    private void showWakingPage(String target, int attempt) {
        String html = "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>"
                + "<body style='margin:0;background:#0b0b0d;color:#fff;font-family:sans-serif;display:flex;"
                + "min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px;box-sizing:border-box'>"
                + "<div><div style='font-size:44px'>🎲</div>"
                + "<h2 style='margin:12px 0 6px;color:#f5c542'>Waking up the server…</h2>"
                + "<p style='margin:0;color:#aaa'>The free server sleeps when idle. This takes up to a minute.<br>"
                + "Attempt " + attempt + " of " + MAX_WAKE_ATTEMPTS + "</p>"
                + "<div style='margin:22px auto 0;width:34px;height:34px;border:4px solid #333;border-top-color:#2f6df6;"
                + "border-radius:50%;animation:s 1s linear infinite'></div></div>"
                + "<style>@keyframes s{to{transform:rotate(360deg)}}</style>"
                + "<script>setTimeout(function(){location.replace(" + org.json.JSONObject.quote(target) + ")},5000)</script>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    @Override
    protected void onStop() {
        super.onStop();
        stoppedAt = SystemClock.elapsedRealtime();
    }

    @Override
    protected void onStart() {
        super.onStart();
        // Coming back after 20+ seconds away: lock the screen until the fingerprint is given.
        if (stoppedAt > 0 && !skipLock && SystemClock.elapsedRealtime() - stoppedAt > 20_000 && vault().lockEnabled() && web != null) {
            web.evaluateJavascript("window.__llLock&&window.__llLock()", null);
        }
        stoppedAt = 0;
    }

    private FingerprintVault vault() {
        if (vault == null) vault = new FingerprintVault(this, prefs);
        return vault;
    }

    /** Reports a fingerprint result back to the web page (see public/js/bio.js). */
    private void bioResult(String id, boolean ok, String payload) {
        runOnUiThread(() -> web.evaluateJavascript("window.__llBio&&window.__llBio("
                + org.json.JSONObject.quote(id) + "," + ok + "," + org.json.JSONObject.quote(payload == null ? "" : payload) + ")", null));
    }

    /** Exposed to the web app as window.LudoApp. */
    private class Bridge {
        @JavascriptInterface
        public void reconnect() { runOnUiThread(MainActivity.this::loadStart); }

        @JavascriptInterface
        public String version() { return BuildConfig.VERSION_NAME; }

        @JavascriptInterface
        public String permissionStatus() {
            try {
                JSONObject o = new JSONObject();
                for (String k : new String[] { "mic", "camera", "location", "storage" }) o.put(k, hasPerm(k));
                return o.toString();
            } catch (Exception e) { return "{}"; }
        }

        @JavascriptInterface
        public void requestPermission(String kind) { runOnUiThread(() -> askPerm(kind)); }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(() -> {
                try {
                    skipLock = true;
                    startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
                } catch (Exception ignored) { }
            });
        }

        @JavascriptInterface
        public boolean isFullscreen() { return MainActivity.this.isFullscreen(); }

        @JavascriptInterface
        public boolean biometricAvailable() { return vault().available(); }

        @JavascriptInterface
        public boolean biometricEnabled() { return vault().enabled(); }

        @JavascriptInterface
        public String biometricName() { return vault().name(); }

        @JavascriptInterface
        public void biometricEnroll(String id, String token, String name) {
            runOnUiThread(() -> vault().enroll(token, name, (ok, payload) -> bioResult(id, ok, payload)));
        }

        @JavascriptInterface
        public void biometricLogin(String id) {
            runOnUiThread(() -> vault().login((ok, payload) -> bioResult(id, ok, payload)));
        }

        @JavascriptInterface
        public void biometricDisable() { vault().disable(); }

        @JavascriptInterface
        public boolean lockEnabled() { return vault().lockEnabled(); }

        @JavascriptInterface
        public void lockSet(String id, boolean on) {
            runOnUiThread(() -> vault().setLock(on, (ok, payload) -> bioResult(id, ok, payload)));
        }

        @JavascriptInterface
        public void lockUnlock(String id) {
            runOnUiThread(() -> vault().authenticate("Touch the sensor to unlock", (ok, payload) -> bioResult(id, ok, payload)));
        }

        @JavascriptInterface
        public void setFullscreen(boolean on) {
            prefs.edit().putBoolean(KEY_FULLSCREEN, on).apply();
            runOnUiThread(MainActivity.this::applyFullscreen);
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        // Let the web app handle Back first (close dialogs, leave-match confirmation, return to home).
        web.evaluateJavascript("(function(){try{return !!(window.__llBack && window.__llBack());}catch(e){return false;}})()",
                handled -> {
                    if (!"true".equals(handled)) moveTaskToBack(true);
                });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }
}

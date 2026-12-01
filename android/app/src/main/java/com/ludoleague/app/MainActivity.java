package com.ludoleague.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;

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
public class MainActivity extends Activity {

    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String LOCAL_URL = "https://" + ASSET_HOST + "/index.html";
    private static final String PREFS = "ludo_league";
    private static final String KEY_SERVER = "server_url";
    private static final String KEY_FULLSCREEN = "fullscreen";

    private WebView web;
    private WebViewAssetLoader assetLoader;
    private SharedPreferences prefs;
    private boolean showingLocal = false;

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
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new Client());

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            loadStart();
        }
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
        String u = prefs.getString(KEY_SERVER, BuildConfig.SERVER_URL);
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
        Toast.makeText(this, "Can't reach the Ludo League server — offline mode", Toast.LENGTH_LONG).show();
        loadLocal();
    }

    private void showServerSettings() {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint("https://your-ludo-league-server.com");
        input.setText(serverUrl());
        int pad = (int) (20 * getResources().getDisplayMetrics().density);
        FrameLayout box = new FrameLayout(this);
        box.setPadding(pad, pad / 2, pad, 0);
        box.addView(input);

        new AlertDialog.Builder(this)
                .setTitle("Server address")
                .setMessage("Enter the address of your Ludo League server to log in and play online.")
                .setView(box)
                .setPositiveButton("Save", (d, w) -> {
                    String v = input.getText().toString().trim();
                    if (!v.isEmpty() && !v.matches("(?i)^https?://.+")) v = "https://" + v;
                    prefs.edit().putString(KEY_SERVER, v).apply();
                    loadStart();
                })
                .setNeutralButton("Default", (d, w) -> {
                    prefs.edit().remove(KEY_SERVER).apply();
                    loadStart();
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    /** Exposed to the web app as window.LudoApp. */
    private class Bridge {
        @JavascriptInterface
        public void openSettings() { runOnUiThread(MainActivity.this::showServerSettings); }

        @JavascriptInterface
        public void reconnect() { runOnUiThread(MainActivity.this::loadStart); }

        @JavascriptInterface
        public String serverUrl() { return MainActivity.this.serverUrl(); }

        @JavascriptInterface
        public String version() { return BuildConfig.VERSION_NAME; }

        @JavascriptInterface
        public boolean isFullscreen() { return MainActivity.this.isFullscreen(); }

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

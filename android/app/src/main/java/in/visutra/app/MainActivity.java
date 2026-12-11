package in.visutra.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

/**
 * The whole VISUTRA app: visutra.in shown inside the app (a WebView, no Chrome bar).
 *
 *  - Opens the Billing Portal (same start page the old app used).
 *  - Tells the website it is inside the app: "VISUTRA-App" in the user agent + ?source=app,
 *    so the site switches to its app look (bottom tabs, no footer/ads).
 *  - window.AndroidBridge (AndroidBridge.java) lets pages save PDFs/Excel to Downloads and share
 *    statements to WhatsApp.
 *  - visutra.in pages open inside the app; everything else (WhatsApp, phone, e-mail, UPI, other
 *    websites) opens in the phone's own app for it.
 *  - File upload (payment sheets, label PDFs, photos), back button, "no internet" screen.
 */
public class MainActivity extends AppCompatActivity {

    private static final String START_URL = "https://visutra.in/billing/portal.html?source=app";
    private static final int FILE_CHOOSER = 1001;
    private static final int STORAGE_PERMISSION = 1002;

    private WebView web;
    private ProgressBar progress;
    private ValueCallback<Uri[]> fileCallback;
    private boolean showingOffline = false;
    private String lastUrl = START_URL;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);

        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        progress.setVisibility(View.GONE);
        if (Build.VERSION.SDK_INT >= 21) {
            progress.setProgressTintList(android.content.res.ColorStateList.valueOf(getResources().getColor(R.color.theme)));
        }
        FrameLayout.LayoutParams pl = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3));
        root.addView(progress, pl);

        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);          // login session, drafts, filters
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setSupportMultipleWindows(false);    // window.open / target=_blank load in the same screen
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        if (Build.VERSION.SDK_INT >= 21) s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " VISUTRA-App/" + appVersion());

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= 21) cm.setAcceptThirdPartyCookies(web, true);

        web.addJavascriptInterface(new AndroidBridge(this), "AndroidBridge");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, userAgent, contentDisposition, mimeType, length) ->
                download(url, userAgent, contentDisposition, mimeType));

        askStoragePermissionIfOldAndroid();

        if (savedInstanceState != null && web.restoreState(savedInstanceState) != null) return;
        web.loadUrl(startUrlFrom(getIntent()));
    }

    /** A visutra.in link that opened the app goes straight to that page; otherwise the portal. */
    private String startUrlFrom(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        if (data != null && isOurs(data)) {
            Uri.Builder b = data.buildUpon();
            if (data.getQueryParameter("source") == null) b.appendQueryParameter("source", "app");
            return b.build().toString();
        }
        return START_URL;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent != null && intent.getData() != null && isOurs(intent.getData())) web.loadUrl(startUrlFrom(intent));
    }

    private static boolean isOurs(Uri u) {
        String host = u.getHost();
        String scheme = u.getScheme();
        return host != null && ("https".equals(scheme) || "http".equals(scheme))
                && (host.equals("visutra.in") || host.endsWith(".visutra.in"));
    }

    /** Open a non-visutra link in the phone's own app (browser, WhatsApp, dialer, mail, UPI…). */
    private boolean openOutside(Uri uri) {
        try {
            Intent i;
            if ("intent".equals(uri.getScheme())) {
                i = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME);
                i.addCategory(Intent.CATEGORY_BROWSABLE);
                i.setComponent(null);
                i.setSelector(null);
                try {
                    startActivity(i);
                } catch (ActivityNotFoundException e) {
                    String fallback = i.getStringExtra("browser_fallback_url");
                    if (fallback != null) startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(fallback)));
                    else toast("No app found to open this link");
                }
                return true;
            }
            i = new Intent(Intent.ACTION_VIEW, uri);
            startActivity(i);
        } catch (Exception e) {
            toast("No app found to open this link");
        }
        return true;
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return route(request.getUrl());
        }

        @SuppressWarnings("deprecation")
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {   // Android 5–6
            return route(Uri.parse(url));
        }

        private boolean route(Uri uri) {
            String scheme = uri.getScheme() == null ? "" : uri.getScheme();
            if (scheme.equals("about") || scheme.equals("data") || scheme.equals("blob") || scheme.equals("javascript")) return false;
            if (isOurs(uri)) return false;                 // our own pages stay in the app
            return openOutside(uri);                       // wa.me, tel:, mailto:, upi:, other websites
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (url != null && url.startsWith("http")) lastUrl = url;
            progress.setVisibility(View.VISIBLE);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            progress.setVisibility(View.GONE);
            CookieManager.getInstance().flush();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) showOffline();
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
            if (Build.VERSION.SDK_INT < 23) showOffline();   // Android 5 only gets this one
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public void onProgressChanged(WebView view, int newProgress) {
            progress.setProgress(newProgress);
            if (newProgress >= 100) progress.setVisibility(View.GONE);
        }

        /** <input type="file"> — payment sheets, label PDFs, photos. */
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            Intent pick;
            try {
                pick = params.createIntent();
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                String[] types = params.getAcceptTypes();
                if (types == null || types.length == 0 || (types.length == 1 && (types[0] == null || types[0].isEmpty()))) {
                    pick.setType("*/*");
                } else if (looksLikeExtensions(types)) {
                    pick.setType("*/*");   // accept=".xlsx,.csv" — Android can't filter by extension, show all
                }
            } catch (Exception e) {
                pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("*/*");
            }
            try {
                startActivityForResult(Intent.createChooser(pick, "Choose file"), FILE_CHOOSER);
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                toast("No app found to pick a file");
                return false;
            }
            return true;
        }
    }

    private static boolean looksLikeExtensions(String[] types) {
        for (String t : types) if (t != null && (t.startsWith(".") || t.contains(","))) return true;
        return false;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_CHOOSER || fileCallback == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int n = data.getClipData().getItemCount();
                result = new Uri[n];
                for (int i = 0; i < n; i++) result[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
        }
        fileCallback.onReceiveValue(result);
        fileCallback = null;
    }

    /** Normal https downloads (blob: downloads go through AndroidBridge.saveFile instead). */
    private void download(String url, String userAgent, String contentDisposition, String mimeType) {
        if (url == null) return;
        if (!url.startsWith("http")) { toast("Could not download this file"); return; }
        try {
            String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
            DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url));
            r.setMimeType(mimeType);
            String cookies = CookieManager.getInstance().getCookie(url);
            if (cookies != null) r.addRequestHeader("Cookie", cookies);
            r.addRequestHeader("User-Agent", userAgent);
            r.setTitle(name);
            r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            dm.enqueue(r);
            toast("Downloading " + name);
        } catch (Exception e) {
            openOutside(Uri.parse(url));
        }
    }

    /** Android 6–9 need the user's OK to save into Downloads (10+ don't). */
    private void askStoragePermissionIfOldAndroid() {
        if (Build.VERSION.SDK_INT >= 23 && Build.VERSION.SDK_INT <= 28
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, STORAGE_PERMISSION);
        }
    }

    private void showOffline() {
        showingOffline = true;
        progress.setVisibility(View.GONE);
        String html = "<html><head><meta name='viewport' content='width=device-width,initial-scale=1'></head>"
                + "<body style='font-family:sans-serif;text-align:center;padding:60px 24px;color:#1A1A1A'>"
                + "<div style='font-size:46px'>&#128246;</div>"
                + "<h2 style='margin:12px 0 6px'>You're offline</h2>"
                + "<p style='color:#666'>Check your internet connection and try again.</p>"
                + "<button onclick='location.href=\"" + lastUrl.replace("\"", "%22").replace("'", "%27") + "\"' "
                + "style='margin-top:18px;background:#FF5A00;color:#fff;border:0;border-radius:10px;padding:12px 26px;font-size:16px'>Try again</button>"
                + "</body></html>";
        web.loadDataWithBaseURL("https://visutra.in/", html, "text/html", "UTF-8", null);
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (showingOffline) { showingOffline = false; web.loadUrl(lastUrl); return; }
        if (web.canGoBack()) { web.goBack(); return; }
        super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();   // stay logged in after the app is closed
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.removeJavascriptInterface("AndroidBridge");
            web.destroy();
        }
        super.onDestroy();
    }

    private String appVersion() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
        catch (Exception e) { return "1"; }
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private void toast(String msg) { Toast.makeText(this, msg, Toast.LENGTH_SHORT).show(); }
}

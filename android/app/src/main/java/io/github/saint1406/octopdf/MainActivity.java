package io.github.saint1406.octopdf;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * OCTO PDF Editor на Android: та же страница, что на компьютере, из assets/www приложения по адресу
 * https://appassets.androidplatform.net/www/ (безопасный источник: модули, воркер pdf.js, fetch).
 * Нативная часть делает то, чего страница сама не умеет: берёт файлы от других приложений
 * («Открыть с помощью», «Поделиться»), сохраняет через системный диалог, делится готовым файлом,
 * обрабатывает кнопку «Назад» и красит системные панели под тему.
 */
public class MainActivity extends ComponentActivity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String START = "https://" + HOST + "/www/index.html";
    private static final long MAX_FILE = 200L * 1024 * 1024;

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private WebView web;
    private boolean pageReady;
    private String incoming;            // {"name","data"} для страницы
    private ValueCallback<Uri[]> chooserCallback;
    private byte[] pendingSave;
    private int pendingSaveId;
    private ActivityResultLauncher<Intent> chooser;
    private ActivityResultLauncher<Intent> saver;

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        chooser = registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), r -> {
            if (chooserCallback != null) {
                chooserCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r.getResultCode(), r.getData()));
                chooserCallback = null;
            }
        });
        saver = registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), r -> {
            byte[] bytes = pendingSave;
            int id = pendingSaveId;
            pendingSave = null;
            Uri uri = r.getData() != null ? r.getData().getData() : null;
            if (r.getResultCode() != RESULT_OK || uri == null || bytes == null) { saved(id, false); return; }
            io.execute(() -> {
                boolean ok = false;
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    if (out != null) { out.write(bytes); ok = true; }
                } catch (IOException e) {
                    runOnUiThread(() -> Toast.makeText(this, getString(R.string.save_failed) + ": " + e.getMessage(), Toast.LENGTH_LONG).show());
                }
                saved(id, ok);
            });
        });

        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(true);

        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .setDomain(HOST)
                .addPathHandler("/www/", this::asset)
                .build();
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                if (incoming != null) notifyIncoming();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (chooserCallback != null) chooserCallback.onReceiveValue(null);
                chooserCallback = callback;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                String[] types = params.getAcceptTypes();
                boolean images = types != null && types.length > 0 && types[0].startsWith("image/");
                i.setType(images ? "image/*" : "application/pdf");
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try { chooser.launch(i); } catch (ActivityNotFoundException e) { chooserCallback = null; return false; }
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "OctoAndroid");

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                web.evaluateJavascript("window.octoBack ? String(window.octoBack()) : 'false'", v -> {
                    if (!"\"true\"".equals(v) && !"true".equals(v)) {
                        setEnabled(false);
                        getOnBackPressedDispatcher().onBackPressed();
                        setEnabled(true);
                    }
                });
            }
        });

        applyBars("dark");
        handleIntent(getIntent());
        if (savedInstanceState == null) web.loadUrl(START);
        else web.restoreState(savedInstanceState);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIntent(intent);
    }

    @Override
    protected void onDestroy() {
        io.shutdown();
        web.destroy();
        super.onDestroy();
    }

    /* ---------- файлы приложения ---------- */
    private static final Map<String, String> TYPES = new HashMap<>();
    static {
        TYPES.put("html", "text/html"); TYPES.put("js", "text/javascript"); TYPES.put("mjs", "text/javascript");
        TYPES.put("css", "text/css"); TYPES.put("json", "application/json"); TYPES.put("webmanifest", "application/manifest+json");
        TYPES.put("svg", "image/svg+xml"); TYPES.put("png", "image/png"); TYPES.put("ttf", "font/ttf");
        TYPES.put("bcmap", "application/octet-stream"); TYPES.put("pfb", "application/octet-stream");
        TYPES.put("txt", "text/plain"); TYPES.put("wasm", "application/wasm");
    }

    private WebResourceResponse asset(String path) {
        if (path.isEmpty()) path = "index.html";
        String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String type = TYPES.containsKey(ext) ? TYPES.get(ext) : "application/octet-stream";
        try {
            InputStream in = getAssets().open("www/" + path);
            WebResourceResponse r = new WebResourceResponse(type, type.startsWith("text/") ? "utf-8" : null, in);
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "no-cache");
            r.setResponseHeaders(h);
            return r;
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(),
                    new ByteArrayInputStream(new byte[0]));
        }
    }

    /* ---------- файлы от других приложений ---------- */
    private void handleIntent(Intent intent) {
        if (intent == null) return;
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(intent.getAction())) uri = intent.getData();
        else if (Intent.ACTION_SEND.equals(intent.getAction())) {
            uri = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class)
                    : intent.getParcelableExtra(Intent.EXTRA_STREAM);
        }
        if (uri == null) return;
        final Uri u = uri;
        io.execute(() -> {
            try (InputStream in = getContentResolver().openInputStream(u)) {
                if (in == null) throw new IOException("no stream");
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] chunk = new byte[1 << 16];
                int n;
                while ((n = in.read(chunk)) > 0) {
                    buf.write(chunk, 0, n);
                    if (buf.size() > MAX_FILE) throw new IOException(getString(R.string.too_big));
                }
                JSONObject o = new JSONObject();
                o.put("name", displayName(u));
                o.put("data", Base64.encodeToString(buf.toByteArray(), Base64.NO_WRAP));
                String json = o.toString();
                runOnUiThread(() -> { incoming = json; if (pageReady) notifyIncoming(); });
            } catch (IOException | JSONException | SecurityException e) {
                runOnUiThread(() -> Toast.makeText(this, getString(R.string.open_failed) + ": " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        });
    }

    private void notifyIncoming() {
        web.evaluateJavascript("window.octoIncoming && window.octoIncoming()", null);
    }

    private String displayName(Uri uri) {
        String name = null;
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) { }
        if (name == null) name = uri.getLastPathSegment();
        if (name == null || name.isEmpty()) name = "document.pdf";
        return name;
    }

    private void saved(int id, boolean ok) {
        runOnUiThread(() -> web.evaluateJavascript("window.octoSaved && window.octoSaved(" + id + "," + ok + ")", null));
    }

    private void applyBars(String theme) {
        boolean dark = !"light".equals(theme);
        Window w = getWindow();
        int bar = dark ? Color.rgb(0x22, 0x24, 0x2b) : Color.WHITE;
        w.setStatusBarColor(bar);
        w.setNavigationBarColor(dark ? Color.rgb(0x22, 0x24, 0x2b) : Color.WHITE);
        View decor = w.getDecorView();
        decor.setBackgroundColor(dark ? Color.rgb(0x16, 0x17, 0x1c) : Color.rgb(0xee, 0xf0, 0xf4));
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, decor);
        c.setAppearanceLightStatusBars(!dark);
        c.setAppearanceLightNavigationBars(!dark);
    }

    /** То, что страница может попросить у телефона (window.OctoAndroid). */
    private class Bridge {
        @JavascriptInterface
        public String takeIncoming() {
            String s = incoming;
            incoming = null;
            return s == null ? "" : s;
        }

        @JavascriptInterface
        public void saveFile(String b64, String name, int id) {
            byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
            runOnUiThread(() -> {
                pendingSave = bytes;
                pendingSaveId = id;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("application/pdf");
                i.putExtra(Intent.EXTRA_TITLE, name);
                try { saver.launch(i); } catch (ActivityNotFoundException e) { pendingSave = null; saved(id, false); }
            });
        }

        @JavascriptInterface
        public void shareFile(String b64, String name) {
            byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
            io.execute(() -> {
                try {
                    File dir = new File(getCacheDir(), "shared");
                    if (!dir.exists() && !dir.mkdirs()) throw new IOException("cache");
                    File[] old = dir.listFiles();
                    if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    File f = new File(dir, name.replaceAll("[\\\\/:*?\"<>|]", "_"));
                    try (FileOutputStream out = new FileOutputStream(f)) { out.write(bytes); }
                    Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", f);
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType("application/pdf");
                    send.putExtra(Intent.EXTRA_STREAM, uri);
                    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    runOnUiThread(() -> startActivity(Intent.createChooser(send, getString(R.string.share))));
                } catch (Exception e) {
                    runOnUiThread(() -> Toast.makeText(MainActivity.this, e.getMessage(), Toast.LENGTH_LONG).show());
                }
            });
        }

        @JavascriptInterface
        public void setTheme(String theme) {
            runOnUiThread(() -> applyBars(theme));
        }
    }
}

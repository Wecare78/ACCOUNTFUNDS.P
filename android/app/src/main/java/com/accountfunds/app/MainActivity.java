package com.accountfunds.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {

    private static final int APP_DARK_BG = Color.parseColor("#050A14");

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        configureSystemBars();
        configureWebView();
        configureBackNavigation();
    }

    @SuppressWarnings("deprecation")
    private void configureSystemBars() {
        Window window = getWindow();
        if (window == null) {
            return;
        }
        window.setStatusBarColor(APP_DARK_BG);
        window.setNavigationBarColor(APP_DARK_BG);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
        }
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
        }
    }

    private void configureWebView() {
        Bridge capacitorBridge = getBridge();
        if (capacitorBridge == null || capacitorBridge.getWebView() == null) {
            return;
        }

        WebView webView = capacitorBridge.getWebView();
        webView.setBackgroundColor(APP_DARK_BG);

        WebSettings settings = webView.getSettings();
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);

        capacitorBridge.setWebViewClient(new BridgeWebViewClient(capacitorBridge) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request != null && request.getUrl() != null && handleExternalUri(request.getUrl())) {
                    return true;
                }
                return super.shouldOverrideUrlLoading(view, request);
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url != null && handleExternalUri(Uri.parse(url))) {
                    return true;
                }
                return super.shouldOverrideUrlLoading(view, url);
            }
        });
    }

    private boolean handleExternalUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
        String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";

        boolean isPaymentOrDeepLink =
            "upi".equals(scheme) ||
            "phonepe".equals(scheme) ||
            "tez".equals(scheme) ||
            "paytmmp".equals(scheme) ||
            "gpay".equals(scheme) ||
            "tg".equals(scheme) ||
            "whatsapp".equals(scheme) ||
            "tel".equals(scheme) ||
            "mailto".equals(scheme) ||
            "t.me".equals(host) ||
            "telegram.me".equals(host) ||
            "wa.me".equals(host);

        if (!isPaymentOrDeepLink) {
            return false;
        }

        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException ignored) {
            // Target app is not installed on this device; prevent WebView ERR_UNKNOWN_URL_SCHEME crash
        }
        return true;
    }

    private void configureBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                Bridge capacitorBridge = getBridge();
                WebView webView = capacitorBridge != null ? capacitorBridge.getWebView() : null;
                if (webView == null) {
                    finish();
                    return;
                }

                webView.evaluateJavascript(
                    "(function(){try{return typeof window.__handleAndroidHardwareBack==='function'?window.__handleAndroidHardwareBack():'allow-exit';}catch(e){return 'allow-exit';}})()",
                    value -> {
                        if ("\"handled\"".equals(value)) {
                            return;
                        }
                        if (webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            finish();
                        }
                    }
                );
            }
        });
    }
}

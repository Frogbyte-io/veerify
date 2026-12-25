package io.veerify.app;

import android.net.Uri;
import android.os.Build;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.FirebaseApp;

@CapacitorPlugin(name = "VeerifyShell")
public class VeerifyShellPlugin extends Plugin {

    private boolean retrying = false;
    private WebViewListener historyCleaner;

    // Not load(): Bridge.Builder replaces the listener list after the plugins have loaded.
    @Override
    protected void handleOnStart() {
        if (historyCleaner != null) {
            return;
        }
        historyCleaner = new WebViewListener() {
            @Override
            public void onPageLoaded(WebView webView) {
                // So that "back" after a successful retry does not return to the offline page.
                if (retrying && !isOfflinePage(bridge)) {
                    retrying = false;
                    webView.clearHistory();
                }
            }
        };
        bridge.addWebViewListener(historyCleaner);
    }

    static boolean isOfflinePage(Bridge bridge) {
        String url = bridge.getWebView().getUrl();
        return url != null && url.equals(bridge.getErrorUrl());
    }

    // The offline page's Retry link (www/offline.html). Every other URL keeps Capacitor's own handling.
    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        if (!"veerify".equals(url.getScheme()) || !"retry".equals(url.getHost())) {
            return null;
        }
        if (isOfflinePage(bridge)) {
            retrying = true;
            bridge.getWebView().loadUrl(bridge.getAppUrl());
        }
        return true;
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        JSObject info = new JSObject();
        // False without google-services.json. The web app must not register for push then: it would crash.
        info.put("pushAvailable", !FirebaseApp.getApps(getContext()).isEmpty());
        info.put("appVersion", BuildConfig.VERSION_NAME);
        info.put("build", String.valueOf(BuildConfig.VERSION_CODE));
        info.put("deviceName", deviceName());
        call.resolve(info);
    }

    // The model, not the user's own name for the phone, which often holds their name.
    private static String deviceName() {
        String manufacturer = Build.MANUFACTURER;
        String model = Build.MODEL;
        if (model.toLowerCase(java.util.Locale.ROOT).startsWith(manufacturer.toLowerCase(java.util.Locale.ROOT))) {
            return model;
        }
        return manufacturer + " " + model;
    }
}

package io.veerify.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.webkit.WebView;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsIntent;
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
        info.put("signInScheme", BuildConfig.APPLICATION_ID);
        info.put("opensLinks", opensLinks());
        call.resolve(info);
    }

    // Opens the server's sign-in page in the browser, on top of the app. Nothing else: the page it opens can sign the
    // app in.
    @PluginMethod
    public void openSignInTab(PluginCall call) {
        String url = call.getString("url");
        Uri uri = url == null ? null : Uri.parse(url);
        if (uri == null || !isServerOrigin(uri) || !"/app-sign-in".equals(uri.getEncodedPath())) {
            call.reject("Not the sign-in page of this app's server");
            return;
        }
        CustomTabsIntent tab = new CustomTabsIntent.Builder().build();
        // Null without a browser that has Custom Tabs: the page then opens in whatever browser there is. It cannot
        // come back to this app, whose link filters do not include /app-sign-in.
        String browser = CustomTabsClient.getPackageName(getContext(), null);
        if (browser != null) {
            tab.intent.setPackage(browser);
        }
        try {
            tab.launchUrl(getActivity(), uri);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("No browser can open the sign-in page");
        }
    }

    private Uri serverUrl() {
        return Uri.parse(bridge.getConfig().getServerUrl());
    }

    private boolean isServerOrigin(Uri uri) {
        Uri server = serverUrl();
        return (
            server.getScheme().equalsIgnoreCase(uri.getScheme()) &&
            server.getEncodedAuthority().equalsIgnoreCase(uri.getEncodedAuthority())
        );
    }

    // Whether Android would open a magic link of the server in this app, not in a browser or a chooser.
    private boolean opensLinks() {
        Uri link = serverUrl().buildUpon().encodedPath("/api/auth/magic-link/verify").clearQuery().build();
        Intent intent = new Intent(Intent.ACTION_VIEW, link).addCategory(Intent.CATEGORY_BROWSABLE);
        ResolveInfo target = getContext().getPackageManager().resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY);
        return target != null && getContext().getPackageName().equals(target.activityInfo.packageName);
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

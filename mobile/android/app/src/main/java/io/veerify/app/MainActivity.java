package io.veerify.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Bundle;
import android.webkit.CookieManager;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        createDefaultNotificationChannel();
        registerPlugin(VeerifyShellPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        leaveAppOnBackFromOfflinePage();
    }

    // The WebView saves cookies with a delay: without this, an app closed right after sign-in forgets the session.
    @Override
    public void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    // The manifest's default channel. Created here so it exists before the web app adds its own channels.
    private void createDefaultNotificationChannel() {
        NotificationChannel channel = new NotificationChannel(
            "general",
            getString(R.string.channel_general),
            NotificationManager.IMPORTANCE_DEFAULT
        );
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    // The web app handles the back button, but it is not loaded while the offline page shows. Added after the
    // plugins' callbacks, so this one runs first.
    private void leaveAppOnBackFromOfflinePage() {
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    if (bridge != null && VeerifyShellPlugin.isOfflinePage(bridge)) {
                        moveTaskToBack(true);
                        return;
                    }
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        );
    }
}

package io.veerify.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Intent;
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
        // Before super: the bridge reads the intent there.
        forgetRedeliveredLink(savedInstanceState);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        leaveAppOnBackFromOfflinePage();
    }

    // Android hands the launch intent over again when it recreates the activity or reopens it from recents. Its link
    // or notification tap was handled the first time. A new one arrives through onNewIntent or without these marks.
    private void forgetRedeliveredLink(Bundle savedInstanceState) {
        Intent intent = getIntent();
        if (savedInstanceState != null || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
            intent.setData(null);
            // How the push plugin recognises a tapped notification.
            intent.removeExtra("google.message_id");
        }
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
